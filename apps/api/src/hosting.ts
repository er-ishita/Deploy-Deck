import { BadRequestException } from '@nestjs/common';
import { IsIn, IsString, MaxLength } from 'class-validator';

export class HostingInput {
  @IsIn(['local', 's3', 'firebase', 'railway', 'render']) provider!: string;
  @IsString() @MaxLength(128) destination = '';
  @IsString() @MaxLength(253) customDomain = '';
  @IsString() @MaxLength(512) backendUrl = '';
}

const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export function validBackend(value: string) {
  const parts = /^https:\/\/([^/]+)((?:\/[a-zA-Z0-9._~-]+)*\/?)$/.exec(value);
  return !!parts && value.length <= 512 && hostname.test(parts[1]) && !parts[2].split('/').some(part => part === '.' || part === '..');
}

export function hostingSettings(input: HostingInput) {
  const { provider, destination, backendUrl, customDomain } = input;
  if (backendUrl && !validBackend(backendUrl)) throw new BadRequestException('Use a public HTTPS API base without credentials, port, query or fragment.');
  if (customDomain && !hostname.test(customDomain)) throw new BadRequestException('Enter a hostname such as app.example.com, not a URL.');
  if (provider !== 'local' && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(destination)) throw new BadRequestException('Enter a valid hosting target ID.');
  return { provider, destination: provider === 'local' ? null : destination, customDomain: customDomain.toLowerCase() || null,
    backendUrl: backendUrl.replace(/\/$/, '') || null };
}
