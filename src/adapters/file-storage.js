// Node file storage. One JSON file per key, named by the SHA-256 of the key, so
// a key can never escape the directory. Writes are atomic (temp file + rename)
// and the files are created owner-read/write only.

import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

export function fileStorage(directory, { now = Date.now } = {}) {
  const root = path.resolve(directory);
  const fileFor = (key) =>
    path.join(root, `${createHash("sha256").update(String(key)).digest("hex")}.json`);

  return {
    async get(key) {
      try {
        const raw = await readFile(fileFor(key), "utf8");
        const item = JSON.parse(raw);
        if (item.expiresAt !== null && item.expiresAt <= now()) {
          await unlink(fileFor(key)).catch(() => {});
          return null;
        }
        return item.value;
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },

    async put(key, value, { ttlSeconds } = {}) {
      await mkdir(root, { recursive: true, mode: 0o700 });
      const target = fileFor(key);
      const temporary = `${target}.${randomUUID()}.tmp`;
      const item = {
        value: String(value),
        expiresAt: Number.isFinite(ttlSeconds) ? now() + ttlSeconds * 1000 : null,
      };
      await writeFile(temporary, JSON.stringify(item), { mode: 0o600 });
      await rename(temporary, target);
    },

    async delete(key) {
      try {
        await unlink(fileFor(key));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    },
  };
}
