declare module 'virtual:world-cache-version' {
  /** Fingerprint of the core and generator source this build was made from (see vite.config.ts). */
  const version: string;
  export default version;
}
