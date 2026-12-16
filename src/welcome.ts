const titles = /^(mr|mrs|ms|miss|dr|adv|prof|er|sri|shri|smt)$/i;

// What the scanner says aloud: the first real name, without titles or initials. "P. V. SINDHU" becomes "Sindhu".
export function welcomeText(name: string | null | undefined) {
  const words = (name ?? '').normalize('NFC').split(/[\s.,]+/).filter((word) => /^[\p{L}\p{M}'’-]+$/u.test(word) && !titles.test(word));
  const word = words.find((value) => value.length > 2) ?? words.find((value) => value.length > 1);
  // Capital letters alone can be read out one by one.
  return word ? `Welcome ${word[0].toUpperCase()}${word.slice(1).toLowerCase()}` : 'Welcome';
}
