import { BadGatewayException, BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { IsInt, Length, Matches, Max, Min } from 'class-validator';

export class RepositoryInput {
  @Matches(/^[a-z\d][a-z\d-]{0,38}$/i) owner!: string;
  @Matches(/^(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i) name!: string;
  @IsInt() @Min(1) @Max(1000) page = 1;
}

export class BranchInput extends RepositoryInput {
  @Length(1, 255) branch!: string;
}

@Injectable()
export class GitHub {
  async commit({ owner, name, branch }: { owner: string; name: string; branch: string }) {
    const url = `https://api.github.com/repos/${owner}/${name}/branches/${encodeURIComponent(branch)}`;
    const data = await this.read(url);
    if (data?.name !== branch || !/^[a-f0-9]{40}$/.test(data?.commit?.sha)) {
      throw new BadGatewayException('Cannot resolve the selected branch.');
    }
    return String(data.commit.sha);
  }

  async branches({ owner, name, page }: RepositoryInput) {
    const url = `https://api.github.com/repos/${owner}/${name}/branches?per_page=100&page=${page}`;
    const response = await this.request(url);
    const data = await response.json().catch(() => null);
    if (!Array.isArray(data) || !data.every(item => typeof item?.name === 'string')) {
      throw new BadGatewayException('Cannot load branches from GitHub.');
    }
    return { branches: data.map(item => String(item.name)), more: !!response.headers.get('link')?.includes('rel="next"') };
  }

  private async read(url: string) {
    const response = await this.request(url);
    return response.json().catch(() => null);
  }

  private async request(url: string) {
    const response = await fetch(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'DeployDeck' },
      redirect: 'manual', signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    if (response?.status === 404) throw new BadRequestException('Public repository not found.');
    if (response?.status === 403 || response?.status === 429) {
      throw new ServiceUnavailableException('GitHub request limit reached. Try again later.');
    }
    if (!response?.ok) throw new BadGatewayException('Cannot reach GitHub.');
    return response;
  }
}
