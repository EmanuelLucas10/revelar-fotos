// Prompt de restauração enviado ao Gemini, conforme o tipo de filme.
export function restorePrompt({ slide = false, bw = false } = {}) {
  const color = bw
    ? '- A foto é em preto e branco: mantenha em preto e branco, sem colorir. Ajuste só os tons de cinza.'
    : '- Corrija as cores desbotadas ou com dominante de cor: brancos e cinzas neutros e cores naturais, sem trocar a cor de nada.';
  return `Restaure esta fotografia antiga, digitalizada de um ${slide ? 'slide' : 'negativo'} de filme. É uma restauração fiel, não uma recriação. As pessoas precisam continuar reconhecíveis para a própria família.

ROSTOS (prioridade máxima, se houver pessoas):
- Mantenha exatamente os traços da foto enviada: formato do rosto, olhos, sobrancelhas, nariz, boca, bochechas, testa e linha do cabelo.
- Mantenha a mesma expressão, a mesma idade, a direção do olhar, a inclinação da cabeça e o tom de pele.
- Melhore os rostos apenas com redução de ruído, correção de cor, luz mais equilibrada nas sombras e nitidez leve.
- Não redesenhe, não substitua, não embeleze e não torne o rosto mais simétrico. Não alise a pele, não aumente os olhos e não crie sorriso.
- Onde o rosto estiver borrado ou sem informação, deixe suave. É melhor um rosto menos nítido e fiel do que um rosto nítido e diferente.

MELHORE NO RESTANTE DA IMAGEM:
- Aumente a resolução e a nitidez, recuperando a textura natural de cabelo, tecidos, objetos e cenário.
- Remova linhas finas ou tramas repetidas (vieram da luz usada atrás do filme), ruído, manchas, poeira e riscos.
${color}
- Equilibre a luz e o contraste, recuperando detalhes nas sombras e nas áreas claras.

PRESERVE EXATAMENTE:
- A pose, as mãos, as proporções do corpo, o cabelo, as roupas e os calçados.
- O cenário, o enquadramento e a proporção da imagem.

NÃO FAÇA:
- Não adicione, remova nem substitua pessoas, objetos ou elementos do cenário.
- Não dê aparência de pintura, desenho, 3D ou foto de estúdio.

RESULTADO: fotografia realista, com aparência de foto analógica bem conservada, na maior resolução possível. Antes de finalizar, compare os rostos com os da foto original e corrija qualquer diferença nos traços.`;
}
