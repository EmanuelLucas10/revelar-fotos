# Revelar

App web para celular que revela negativos de filme: aponta a câmera, encontra o fotograma,
fotografa sozinho, inverte, corrige as cores e amplia a imagem. Tudo roda no aparelho.

- Negativos coloridos (C-41), preto e branco e slides, reconhecidos automaticamente
- Captura automática quando a imagem está firme e em foco, com opção de delimitar o recorte
- Ampliação Fiel (Lanczos) ou com IA (Real-ESRGAN, via WebGPU ou WebAssembly)

## Rodar no computador

    python -m http.server 8123

Abra http://localhost:8123. No celular, a câmera exige HTTPS.

## Testes

    node --test tests/

`tests/make_negative.py` simula a foto de um negativo a partir de uma foto comum.

## Estrutura

| Arquivo | Função |
| --- | --- |
| `js/engine.js` | revelação e correção de cores |
| `js/detect.js` | localiza o fotograma, mede foco e movimento |
| `js/edges.js` | segue bordas tortas e separa slide de negativo |
| `js/camera.js` | câmera, foco e captura automática |
| `js/geometry.js` | recorte com perspectiva |
| `js/denoise.js` | ruído de cor |
| `js/prompt.js` | prompt de restauração para o Gemini |
| `js/upscale.js`, `js/worker.js` | ampliação e geração do arquivo |
| `tools/convert_model.py` | converte os pesos da IA para ONNX |

Componentes de terceiros: veja `NOTICE.md`.
