export const FLOW_VERSION = '0.4.3'
export const FLOW_CLIENT_NAME = 'karto'
export const FLOW_CLIENT_TITLE = 'Karto'

/** The release page says what changed. The version comes from the update feed, so it is encoded. */
export function releaseNotesUrl(version: string): string {
  return `https://github.com/addicted-studio/karto/releases/tag/v${encodeURIComponent(version)}`
}
