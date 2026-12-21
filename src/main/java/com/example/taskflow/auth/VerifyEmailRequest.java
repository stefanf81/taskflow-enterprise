package com.example.taskflow.auth;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * @param code the 6 digits from the e-mail. Only its presence and size are validated here, so every
 *     wrong code gets the same answer from the verification itself.
 */
record VerifyEmailRequest(@NotBlank @Size(max = 16) String code) {}
