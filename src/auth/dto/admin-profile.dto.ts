/** What the admin UI is allowed to know about the signed-in owner. */
export interface AdminProfile {
  id: string;
  username: string;
  lastLoginAt: Date | null;
}

/** Result of a successful login, before the controller turns it into cookies. */
export interface IssuedSession {
  accessToken: string;
  /** Double-submit value; the client echoes it in `X-CSRF-Token`. */
  csrfToken: string;
  profile: AdminProfile;
}
