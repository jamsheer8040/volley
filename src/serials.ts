// People may type the whole ticket number. The code always ends with a letter, so what follows it is the serial number.
export const withoutCode = (text: string) => text.replace(/[A-Z0-9]*[A-Z](?=\d)/gi, '');

// Reads ticket numbers typed as "8041, 8045, 8050-8060". Returns them once each in order, or null when something is not a number.
export function parseSerials(text: string, most = 2000): number[] | null {
  const found = new Set<number>();
  for (const part of withoutCode(text).replace(/\s*[-–]\s*/g, '-').split(/[\s,]+/).filter(Boolean)) {
    const [, from, to = from] = part.match(/^(\d{1,9})(?:-(\d{1,9}))?$/) ?? [];
    if (!from || Number(to) < Number(from) || Number(to) - Number(from) >= most) return null;
    for (let serial = Number(from); serial <= Number(to); serial++) found.add(serial);
    if (found.size > most) return null;
  }
  return [...found].sort((a, b) => a - b);
}

// The short way to write a list of numbers: three or more in a row become a range.
export function writeSerials(serials: Iterable<number>) {
  const runs: number[][] = [];
  for (const serial of [...serials].sort((a, b) => a - b)) {
    const run = runs.at(-1);
    if (run?.at(-1) === serial - 1) run.push(serial); else runs.push([serial]);
  }
  return runs.map((run) => run.length > 2 ? `${run[0]}-${run.at(-1)}` : run.join(', ')).join(', ');
}
