import assert from 'node:assert/strict';
import test from 'node:test';
import { welcomeText } from '../src/welcome.ts';

test('the spoken welcome uses the first real name only', () => {
  for (const [name, said] of [
    ['ahmad', 'Welcome Ahmad'], ['AHMAD KABEER', 'Welcome Ahmad'], ['Dr. Anu Nair', 'Welcome Anu'], ['P. V. Sindhu', 'Welcome Sindhu'],
    ['K.Rajan', 'Welcome Rajan'], ['Vi Jo', 'Welcome Vi'], ['അനു നായർ', 'Welcome അനു'], ['9876501234', 'Welcome'], ['  ', 'Welcome'], [null, 'Welcome'],
  ] as const) assert.equal(welcomeText(name), said);
});
