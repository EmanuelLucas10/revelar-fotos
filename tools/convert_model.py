"""Converte o Real-ESRGAN general x4v3 (safetensors) para ONNX, só com numpy.

Uso: python tools/convert_model.py model.safetensors models/realesr-general-x4v3.onnx

Os pesos ficam em float16 (metade do tamanho) e viram float32 ao carregar.
PReLU é escrito como a*x + (1-a)*Relu(x), que roda em qualquer backend WebGPU.
"""
import json, struct, sys
import numpy as np

TILE = 160  # precisa ser igual a TILE em js/upscale.js


def varint(n):
    out = b""
    while True:
        b = n & 127
        n >>= 7
        if n:
            out += bytes([b | 128])
        else:
            return out + bytes([b])


def I(field, n):
    return varint(field << 3) + varint(n)


def B(field, data):
    data = data.encode() if isinstance(data, str) else data
    return varint(field << 3 | 2) + varint(len(data)) + data


def attr(name, v):
    if isinstance(v, int):
        return B(1, name) + I(3, v) + I(20, 2)
    if isinstance(v, str):
        return B(1, name) + B(4, v) + I(20, 3)
    return B(1, name) + b"".join(I(8, x) for x in v) + I(20, 7)


nodes, inits = [], []


def node(op, ins, out, **attrs):
    nodes.append(b"".join(B(1, i) for i in ins) + B(2, out) + B(3, out) + B(4, op)
                 + b"".join(B(5, attr(k, v)) for k, v in attrs.items()))
    return out


def tensor(name, a, half=True):
    a = np.ascontiguousarray(a)
    if not half:
        inits.append(b"".join(I(1, d) for d in a.shape) + I(2, 1) + B(8, name) + B(9, a.astype("<f4").tobytes()))
        return name
    inits.append(b"".join(I(1, d) for d in a.shape) + I(2, 10) + B(8, name + "_h") + B(9, a.astype("<f2").tobytes()))
    return node("Cast", [name + "_h"], name, to=1)


def value(name, dims):
    shape = b"".join(B(1, I(1, d)) for d in dims)
    return B(1, name) + B(2, B(1, I(1, 1) + B(2, shape)))


raw = open(sys.argv[1], "rb").read()
n = struct.unpack("<Q", raw[:8])[0]
head = json.loads(raw[8:8 + n])


def load(key):
    h = head[key]
    assert h["dtype"] == "F32"
    a, b = h["data_offsets"]
    return np.frombuffer(raw[8 + n + a:8 + n + b], "<f4").reshape(h["shape"])


x = "input"
for i in range(67):
    w = load(f"body.{i}.weight")
    if w.ndim == 4:
        x = node("Conv", [x, tensor(f"w{i}", w), tensor(f"b{i}", load(f"body.{i}.bias"))], f"c{i}",
                 kernel_shape=[3, 3], pads=[1, 1, 1, 1], strides=[1, 1])
    else:
        a = w.reshape(1, -1, 1, 1)
        r = node("Relu", [x], f"r{i}")
        p = node("Mul", [r, tensor(f"k{i}", 1 - a)], f"p{i}")
        q = node("Mul", [x, tensor(f"a{i}", a)], f"q{i}")
        x = node("Add", [p, q], f"s{i}")
x = node("DepthToSpace", [x], "shuffled", blocksize=4, mode="CRD")
tensor("scales", np.array([1, 1, 4, 4], "f4"), half=False)
base = node("Resize", ["input", "", "scales"], "base", mode="nearest",
            coordinate_transformation_mode="asymmetric", nearest_mode="floor")
node("Add", [x, base], "output")

graph = (b"".join(B(1, v) for v in nodes) + B(2, "realesr-general-x4v3") + b"".join(B(5, t) for t in inits)
         + B(11, value("input", [1, 3, TILE, TILE])) + B(12, value("output", [1, 3, TILE * 4, TILE * 4])))
model = I(1, 8) + B(2, "revelar") + B(7, graph) + B(8, B(1, "") + I(2, 17))
open(sys.argv[2], "wb").write(model)
print(len(model), "bytes")
