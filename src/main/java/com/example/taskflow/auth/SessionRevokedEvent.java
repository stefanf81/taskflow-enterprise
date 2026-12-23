package com.example.taskflow.auth;

/**
 * Published after a login session was revoked (logout with its refresh credential, or reuse of a
 * credential), so long-lived consumers that authenticated with one of its access tokens, such as an
 * open admin event stream, can drop it. On this replica only. Part of the auth module's API, like
 * {@link TokenRevokedEvent}.
 *
 * @param sessionId the session's id, which its access tokens carry as {@value #SESSION_CLAIM}
 */
public record SessionRevokedEvent(String sessionId) {
    /** The access-token claim that names the session. */
    public static final String SESSION_CLAIM = "sid";
}
