import crypto from "crypto";

// Stored as `scrypt$N$r$p$salt$hash` (salt and hash base64) so the cost can be raised later
// without invalidating old hashes: verification reads the parameters from the stored string.
const N = 16384;
const R = 8;
const P = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;
// Refuse absurd parameters from a corrupted or hostile row instead of burning CPU and memory.
const MAX_N = 1 << 20;
const MAX_R = 32;
const MAX_P = 16;

const scrypt = (plain: string, salt: Buffer, n: number, r: number, p: number, keyLen: number) =>
  new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      plain.normalize("NFKC"),
      salt,
      keyLen,
      { N: n, r, p, maxmem: 256 * n * r },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });

export const hashPassword = async (plain: string): Promise<string> => {
  const salt = crypto.randomBytes(SALT_LEN);
  const hash = await scrypt(plain, salt, N, R, P, KEY_LEN);
  return ["scrypt", N, R, P, salt.toString("base64"), hash.toString("base64")].join("$");
};

export const verifyPassword = async (plain: string, stored: string): Promise<boolean> => {
  try {
    if (typeof plain !== "string" || typeof stored !== "string") return false;
    const parts = stored.split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const [n, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
    const okParams =
      Number.isInteger(n) && n >= 2 && n <= MAX_N && (n & (n - 1)) === 0 &&
      Number.isInteger(r) && r >= 1 && r <= MAX_R &&
      Number.isInteger(p) && p >= 1 && p <= MAX_P;
    if (!okParams) return false;
    const salt = Buffer.from(parts[4], "base64");
    const expected = Buffer.from(parts[5], "base64");
    if (salt.length === 0 || expected.length === 0) return false;
    const actual = await scrypt(plain, salt, n, r, p, expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
};
