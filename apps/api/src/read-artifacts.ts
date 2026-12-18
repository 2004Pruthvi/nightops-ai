import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { z } from 'zod';

export function enclosedPath(root: string, name: string): string | undefined {
  const candidate = resolve(root, name);
  const prefix = root.endsWith(sep) ? root : root + sep;
  return candidate.startsWith(prefix) ? candidate : undefined;
}

export function existingArtifact(root: string, name: string, directory = false): string | undefined {
  try {
    const path = enclosedPath(realpathSync(root), name);
    if (path === undefined || realpathSync(path) !== path) return undefined;
    const stat = statSync(path);
    return (directory ? stat.isDirectory() : stat.isFile()) ? path : undefined;
  } catch { return undefined; }
}

export function artifactNames(root: string, directory: boolean): string[] {
  try {
    return readdirSync(root, { withFileTypes: true }).filter((entry) => directory ? entry.isDirectory() : entry.isFile()).map(({ name }) => name);
  } catch { return []; }
}

function parse<T>(text: string, schema: z.ZodType<T>): T | undefined {
  try { return schema.safeParse(JSON.parse(text)).data; }
  catch { return undefined; }
}

export function readArtifact<T>(root: string, name: string, schema: z.ZodType<T>): T | undefined {
  const path = existingArtifact(root, name);
  if (!path) return undefined;
  try { return parse(readFileSync(path, 'utf8'), schema); }
  catch { return undefined; }
}

export function readRecords<T>(root: string, name: string, schema: z.ZodType<T>): T[] | undefined {
  const path = existingArtifact(root, name);
  if (!path) return undefined;
  try {
    return readFileSync(path, 'utf8').split(/\r?\n/).flatMap((line) => {
      const record = line ? parse(line, schema) : undefined;
      return record === undefined ? [] : [record];
    });
  } catch { return undefined; }
}
