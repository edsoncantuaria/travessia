/**
 * Converte string decimal de Currency do Access ("18.9000") para centavos inteiros.
 * Nunca usa ponto flutuante para o valor monetário.
 */
export function currencyStringToCents(value: string): number {
  const raw = value.trim();
  if (raw === "") throw new Error(`Valor monetário vazio`);
  const negative = raw.startsWith("-");
  const unsigned = negative ? raw.slice(1) : raw.startsWith("+") ? raw.slice(1) : raw;
  if (!/^\d+(\.\d+)?$/.test(unsigned)) {
    throw new Error(`Valor monetário inválido: ${value}`);
  }
  const [intPart, fracPart = ""] = unsigned.split(".");
  // Access Currency tem 4 casas decimais; queremos centavos (2 casas).
  // Arredondamento half-up na 3ª casa decimal.
  const fracPadded = (fracPart + "000").slice(0, 3); // 3 casas para decidir arredondamento
  const centsBase = BigInt(intPart) * 100n + BigInt(fracPadded.slice(0, 2));
  const third = Number(fracPadded[2]);
  const rounded = third >= 5 ? centsBase + 1n : centsBase;
  const signed = negative ? -rounded : rounded;
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error(`Valor monetário fora do intervalo seguro: ${value}`);
  }
  return Number(signed);
}

export function centsToBRL(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const intPart = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  const intFormatted = String(intPart).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}R$ ${intFormatted},${frac}`;
}

/**
 * Calcula total em centavos a partir de preco unitário (string currency Access) e quantidade.
 * Quantidade pode ser double (ex.: 2.0). Usa aritmética em inteiros escalados.
 */
export function lineTotalCents(precoUnitCurrency: string, quantidade: number): number {
  const raw = precoUnitCurrency.trim();
  const negative = raw.startsWith("-");
  const unsigned = negative ? raw.slice(1) : raw.startsWith("+") ? raw.slice(1) : raw;
  if (!/^\d+(\.\d+)?$/.test(unsigned)) {
    throw new Error(`Preço unitário inválido: ${precoUnitCurrency}`);
  }
  const [intPart, fracPart = ""] = unsigned.split(".");
  const frac4 = (fracPart + "0000").slice(0, 4); // 4 casas do Currency
  const unit10k = BigInt(intPart) * 10000n + BigInt(frac4); // valor em 1/10000

  // quantidade pode vir como 2 ou 2.0 ou 2.5
  const qStr = String(quantidade);
  if (!/^-?\d+(\.\d+)?$/.test(qStr)) throw new Error(`Quantidade inválida: ${quantidade}`);
  const qNeg = qStr.startsWith("-");
  const qUnsigned = qNeg ? qStr.slice(1) : qStr;
  const [qInt, qFrac = ""] = qUnsigned.split(".");
  const qScale = BigInt(qFrac.length);
  const qScaled = BigInt(qInt + qFrac); // quantidade * 10^qScale
  const denom = 100n * 10n ** qScale; // converte de 10k para centavos considerando escala da qtd

  const rawTotal = unit10k * qScaled;
  const half = denom / 2n;
  const absCents = (rawTotal + half) / denom;
  const sign = negative !== qNeg ? -1n : 1n;
  const signed = sign * absCents;
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error(`Total fora do intervalo seguro`);
  }
  return Number(signed);
}
