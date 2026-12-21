import { ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, randomBytes } from 'node:crypto';

export function encryptVariable(environmentId: string, key: string, value: string) {
  const secret = process.env.VARIABLE_KEY;
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) {
    throw new ServiceUnavailableException('Configure VARIABLE_KEY before saving variables.');
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), nonce);
  cipher.setAAD(Buffer.from(`${environmentId}:${key}`));
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}
