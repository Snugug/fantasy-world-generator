declare module 'virtual:world-cache-version' {
  /** Fingerprint of the core and generator source this build was made from (see vite.config.ts). */
  const version: string;
  export default version;
}

declare module 'virtual:tile-cache-version' {
  /** Fingerprint of the core, generator, and tiles source this build was made from (see vite.config.ts). */
  const version: string;
  export default version;
}
