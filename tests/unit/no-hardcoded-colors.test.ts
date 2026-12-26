import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const RENDERER_SRC = resolve('src/renderer/src');
const TOKENS_FILE = resolve('src/renderer/src/styles/tokens.css');
const COLOR_PATTERN = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g;

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

describe('視覺 Token 紀律（A16）', () => {
  it('src/renderer/src 除 tokens.css 外不得出現寫死色碼（#hex、rgb、hsl）', async () => {
    const files = await collectFiles(RENDERER_SRC);
    const violations: string[] = [];

    for (const file of files) {
      if (resolve(file) === TOKENS_FILE) continue;
      const content = await readFile(file, 'utf8');
      const matches = content.match(COLOR_PATTERN);
      if (matches && matches.length > 0) {
        violations.push(`${relative(RENDERER_SRC, file)}: ${matches.join(', ')}`);
      }
    }

    expect(violations).toEqual([]);
  });
});
