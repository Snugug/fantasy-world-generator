import worldVersion from 'virtual:world-cache-version';

/** The fingerprint this build was made with (see vite.config.ts). */
export const BUILD_GENERATOR_FINGERPRINT: string = worldVersion;

let resolved: Promise<string> | null = null;

/**
 * The generator fingerprint saves are stamped with: the value the world worker keys its cache on
 * (world.worker.ts `versionNow`). A build carries its own; on the dev server the source can change
 * under a running page, so the server is asked for it as it is now (else the build value).
 */
export function generatorFingerprint(): Promise<string> {
  resolved ??= import.meta.env.DEV
    ? fetch('/__world-cache-version', { cache: 'no-store' })
        .then((r) => (r.ok ? r.text() : worldVersion))
        .catch(() => worldVersion)
    : Promise.resolve(worldVersion);
  return resolved;
}
