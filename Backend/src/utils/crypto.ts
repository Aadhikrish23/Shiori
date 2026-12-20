import crypto from "crypto";
import { runtime } from "../module/runtime";

const ALGORITHM = "aes-256-cbc";
// The key (32 bytes) comes from the bound runtime, read at call time.
const secretKey = () => Buffer.from(runtime().settings.cryptoSecret);
const IV_LENGTH = 16;

// 🔐 Encrypt
export function encrypt(text: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);

  const cipher = crypto.createCipheriv(
    ALGORITHM,
    secretKey(),
    iv
  );

  let encrypted = cipher.update(text);
  encrypted = Buffer.concat([encrypted, cipher.final()]);

  return iv.toString("hex") + ":" + encrypted.toString("hex");
}

// 🔓 Decrypt
export function decrypt(text: string): string {
  const parts = text.split(":");

  const iv = Buffer.from(parts[0], "hex");
  const encryptedText = Buffer.from(parts[1], "hex");

  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    secretKey(),
    iv
  );

  let decrypted = decipher.update(encryptedText);
  decrypted = Buffer.concat([decrypted, decipher.final()]);

  return decrypted.toString();
}