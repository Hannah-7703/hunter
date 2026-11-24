/** Identity established by the server-side session, never by request payloads. */
export interface RequestContext {
  userId: string;
}
