import { BadGatewayException, BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Database } from './database';
import { IsInt, Length, Matches, Max, Min } from 'class-validator';
import { detect } from './runtimes';

export class RepositoryInput {
  @Matches(/^[a-z\d][a-z\d-]{0,38}$/i) owner!: string;
  @Matches(/^(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i) name!: string;
  @IsInt() @Min(1) @Max(1000) page = 1;
}

export class BranchInput extends RepositoryInput {
  @Length(1, 255) branch!: string;
}

export const accountRequired = () => process.env.GITHUB_ACCOUNT_REQUIRED === 'true';

@Injectable()
export class GitHub {
  constructor(private readonly db: Database) {}

  async authorize(userId: string, repo: { owner: string; name: string }) {
    if (!accountRequired()) return;
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId }, select: { githubId: true } });
    if (!user.githubId) throw new ForbiddenException('Connect your GitHub account first.');
    const fullName = `${repo.owner}/${repo.name}`;
    const data = await this.read(`https://api.github.com/repos/${fullName}`);
    if (data?.private !== false || data.full_name?.toLowerCase() !== fullName.toLowerCase() || String(data.owner?.id) !== user.githubId) {
      throw new ForbiddenException('Choose a public repository owned by your linked GitHub account.');
    }
  }

  async detect(repo: { owner: string; name: string; branch: string }) {
    const commitSha = await this.commit(repo);
    const data = await this.read(`https://api.github.com/repos/${repo.owner}/${repo.name}/git/trees/${commitSha}?recursive=1`);
    if (data?.truncated || !Array.isArray(data?.tree)) throw new BadGatewayException('Cannot inspect the full repository tree.');
    const files = new Set<string>();
    for (const item of data.tree) if (item.type === 'blob') files.add(item.path);
    return { ...detect(files), commitSha, source: `${repo.owner}/${repo.name}` };
  }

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
