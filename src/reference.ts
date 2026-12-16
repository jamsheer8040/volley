// Used in the browser and on the server. Leaves out characters that are easy to misread: O, 0, I, 1 and L.
export const readableAlphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function newReference() {
  let code = '';
  while (code.length < 8) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    // 248 is the largest multiple of 31 in a byte, so every character is equally likely.
    if (byte < 248) code += readableAlphabet[byte % readableAlphabet.length];
  }
  return 'SV' + code;
}

export const isReference = (value: string) => /^SV[2-9A-HJKMNP-Z]{8}$/.test(value);
