package com.example.taskflow.auth;

/**
 * The signed-in account, for the web client.
 *
 * @param emailVerified whether the address is proven; the customer appointment endpoints answer 403
 *     until it is ({@code POST /api/v1/auth/verify-email}, ADR-025). Always true for an admin.
 */
record LoginResponse(String username, String role, boolean emailVerified) {}
