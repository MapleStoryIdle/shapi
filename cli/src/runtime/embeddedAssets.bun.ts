import { feature } from 'bun:bundle';

import ripgrepArchiveLicense from '../../tools/archives/ripgrep-LICENSE' assert { type: 'file' };
import ripgrepLicense from '../../tools/licenses/ripgrep-LICENSE' assert { type: 'file' };

export interface EmbeddedAsset {
    relativePath: string;
    sourcePath: string;
}

function asset(relativePath: string, sourcePath: string): EmbeddedAsset {
    return {
        relativePath,
        sourcePath
    };
}

export async function loadEmbeddedAssets(): Promise<EmbeddedAsset[]> {
    const assets = [
        asset('tools/archives/ripgrep-LICENSE', ripgrepArchiveLicense),
        asset('tools/licenses/ripgrep-LICENSE', ripgrepLicense)
    ];
    // Keep full-build file imports inside compile-time guards, not just the extraction step.
    if (!__SHAPI_RUNNER_ONLY__) {
        assets.push(
            asset('tools/archives/difftastic-LICENSE', (await import('../../tools/archives/difftastic-LICENSE', { assert: { type: 'file' } })).default),
            asset('tools/licenses/difftastic-LICENSE', (await import('../../tools/licenses/difftastic-LICENSE', { assert: { type: 'file' } })).default),
            asset('tools/tunwg/LICENSE', (await import('../../../shared/tools/tunwg/LICENSE', { assert: { type: 'file' } })).default)
        );
    }

    if (feature('HAPI_TARGET_DARWIN_ARM64')) {
        const rg = await import('../../tools/archives/ripgrep-arm64-darwin.tar.gz', { assert: { type: 'file' } });
        assets.push(asset('tools/archives/ripgrep-arm64-darwin.tar.gz', rg.default));
        if (!__SHAPI_RUNNER_ONLY__) {
            const diff = await import('../../tools/archives/difftastic-arm64-darwin.tar.gz', { assert: { type: 'file' } });
            const tunnel = await import('../../../shared/tools/tunwg/tunwg-arm64-darwin', { assert: { type: 'file' } });
            assets.push(asset('tools/archives/difftastic-arm64-darwin.tar.gz', diff.default), asset('tools/tunwg/tunwg', tunnel.default));
        }
        return assets;
    }

    if (feature('HAPI_TARGET_DARWIN_X64')) {
        const rg = await import('../../tools/archives/ripgrep-x64-darwin.tar.gz', { assert: { type: 'file' } });
        assets.push(asset('tools/archives/ripgrep-x64-darwin.tar.gz', rg.default));
        if (!__SHAPI_RUNNER_ONLY__) {
            const diff = await import('../../tools/archives/difftastic-x64-darwin.tar.gz', { assert: { type: 'file' } });
            const tunnel = await import('../../../shared/tools/tunwg/tunwg-x64-darwin', { assert: { type: 'file' } });
            assets.push(asset('tools/archives/difftastic-x64-darwin.tar.gz', diff.default), asset('tools/tunwg/tunwg', tunnel.default));
        }
        return assets;
    }

    if (feature('HAPI_TARGET_LINUX_ARM64')) {
        const rg = await import('../../tools/archives/ripgrep-arm64-linux.tar.gz', { assert: { type: 'file' } });
        assets.push(asset('tools/archives/ripgrep-arm64-linux.tar.gz', rg.default));
        if (!__SHAPI_RUNNER_ONLY__) {
            const diff = await import('../../tools/archives/difftastic-arm64-linux.tar.gz', { assert: { type: 'file' } });
            const tunnel = await import('../../../shared/tools/tunwg/tunwg-arm64-linux', { assert: { type: 'file' } });
            assets.push(asset('tools/archives/difftastic-arm64-linux.tar.gz', diff.default), asset('tools/tunwg/tunwg', tunnel.default));
        }
        return assets;
    }

    if (feature('HAPI_TARGET_LINUX_X64')) {
        const rg = await import('../../tools/archives/ripgrep-x64-linux.tar.gz', { assert: { type: 'file' } });
        assets.push(asset('tools/archives/ripgrep-x64-linux.tar.gz', rg.default));
        if (!__SHAPI_RUNNER_ONLY__) {
            const diff = await import('../../tools/archives/difftastic-x64-linux.tar.gz', { assert: { type: 'file' } });
            const tunnel = await import('../../../shared/tools/tunwg/tunwg-x64-linux', { assert: { type: 'file' } });
            assets.push(asset('tools/archives/difftastic-x64-linux.tar.gz', diff.default), asset('tools/tunwg/tunwg', tunnel.default));
        }
        return assets;
    }

    if (feature('HAPI_TARGET_WIN32_X64')) {
        const rg = await import('../../tools/archives/ripgrep-x64-win32.tar.gz', { assert: { type: 'file' } });
        assets.push(asset('tools/archives/ripgrep-x64-win32.tar.gz', rg.default));
        if (!__SHAPI_RUNNER_ONLY__) {
            const diff = await import('../../tools/archives/difftastic-x64-win32.tar.gz', { assert: { type: 'file' } });
            const tunnel = await import('../../../shared/tools/tunwg/tunwg-x64-win32.exe', { assert: { type: 'file' } });
            assets.push(asset('tools/archives/difftastic-x64-win32.tar.gz', diff.default), asset('tools/tunwg/tunwg.exe', tunnel.default));
        }
        return assets;
    }

    throw new Error('No build target feature flag set. Build with --feature=HAPI_TARGET_*.');
}
