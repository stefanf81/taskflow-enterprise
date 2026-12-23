package com.example.taskflow.auth;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.JwtEncoderParameters;

@ExtendWith(MockitoExtension.class)
class TokenProviderTest {

    @Mock
    private JwtEncoder encoder;

    @Mock
    private Authentication authentication;

    private TokenProvider tokenProvider;

    @BeforeEach
    void setUp() {
        tokenProvider = new TokenProvider(encoder, new JwtProperties("test-issuer", "test-audience", 3600L));
    }

    @Test
    void generateToken_shouldEncodeJwt() {
        GrantedAuthority authority = () -> "ROLE_ADMIN";
        when(authentication.getAuthorities()).thenAnswer(invocation -> List.of(authority));
        when(authentication.getName()).thenReturn("admin@test.com");

        Jwt mockJwt = Jwt.withTokenValue("encoded-jwt-value")
                .header("alg", "RS256")
                .subject("admin@test.com")
                .issuedAt(Instant.now())
                .expiresAt(Instant.now().plusSeconds(3600))
                .issuer("test-issuer")
                .claim("scope", "ROLE_ADMIN")
                .build();
        when(encoder.encode(any(JwtEncoderParameters.class))).thenReturn(mockJwt);

        String token = tokenProvider.generateToken(authentication, null, 0);

        assertEquals("encoded-jwt-value", token);
        verify(encoder).encode(any(JwtEncoderParameters.class));
    }

    @Test
    void generateToken_shouldUseCustomIssuerAndAudience() {
        TokenProvider customProvider =
                new TokenProvider(encoder, new JwtProperties("custom-issuer", "custom-audience", 7200L));

        GrantedAuthority authority = () -> "ROLE_CUSTOMER";
        when(authentication.getAuthorities()).thenAnswer(invocation -> List.of(authority));
        when(authentication.getName()).thenReturn("user@test.com");

        Jwt mockJwt = Jwt.withTokenValue("custom-token")
                .header("alg", "RS256")
                .subject("user@test.com")
                .issuedAt(Instant.now())
                .expiresAt(Instant.now().plusSeconds(3600))
                .claim("scope", "ROLE_CUSTOMER")
                .build();
        when(encoder.encode(any(JwtEncoderParameters.class))).thenReturn(mockJwt);

        String token = customProvider.generateToken(authentication, null, 0);
        assertEquals("custom-token", token);
        var parameters = org.mockito.ArgumentCaptor.forClass(JwtEncoderParameters.class);
        verify(encoder).encode(parameters.capture());
        var claims = parameters.getValue().getClaims();
        assertEquals("custom-issuer", claims.getClaimAsString("iss"));
        assertEquals(java.util.List.of("custom-audience"), claims.getAudience());
        assertEquals(
                java.time.Duration.ofSeconds(7200),
                java.time.Duration.between(claims.getIssuedAt(), claims.getExpiresAt()));
    }

    @Test
    void generateToken_shouldIncludeScopeClaim() {
        GrantedAuthority authority1 = () -> "ROLE_ADMIN";
        GrantedAuthority authority2 = () -> "FACTOR_PASSWORD";
        when(authentication.getAuthorities()).thenAnswer(invocation -> List.of(authority1, authority2));
        when(authentication.getName()).thenReturn("admin@test.com");

        Jwt mockJwt = Jwt.withTokenValue("scope-token")
                .header("alg", "RS256")
                .issuedAt(Instant.now())
                .expiresAt(Instant.now().plusSeconds(3600))
                .claim("scope", "ROLE_ADMIN FACTOR_PASSWORD")
                .build();
        when(encoder.encode(any(JwtEncoderParameters.class))).thenReturn(mockJwt);

        tokenProvider.generateToken(authentication, null, 0);

        ArgumentCaptor<JwtEncoderParameters> captor = ArgumentCaptor.forClass(JwtEncoderParameters.class);
        verify(encoder).encode(captor.capture());
        String scope = captor.getValue().getClaims().getClaimAsString("scope");
        assertTrue(scope.contains("ROLE_ADMIN"));
        assertTrue(scope.contains("FACTOR_PASSWORD"));
    }

    @Test
    void generateToken_shouldSetOneHourExpiry() {
        GrantedAuthority authority = () -> "ROLE_CUSTOMER";
        when(authentication.getAuthorities()).thenAnswer(invocation -> List.of(authority));
        when(authentication.getName()).thenReturn("user@test.com");

        Jwt mockJwt = Jwt.withTokenValue("exp-token")
                .header("alg", "RS256")
                .subject("user@test.com")
                .issuedAt(Instant.now())
                .expiresAt(Instant.now().plusSeconds(3600))
                .claim("scope", "ROLE_CUSTOMER")
                .build();
        when(encoder.encode(any(JwtEncoderParameters.class))).thenReturn(mockJwt);

        tokenProvider.generateToken(authentication, null, 0);
        ArgumentCaptor<JwtEncoderParameters> captor = ArgumentCaptor.forClass(JwtEncoderParameters.class);
        verify(encoder).encode(captor.capture());
        var claims = captor.getValue().getClaims();
        Instant expiresAt = claims.getExpiresAt();
        Instant issuedAt = claims.getIssuedAt();
        assertNotNull(expiresAt);
        assertNotNull(issuedAt);
        assertEquals(3600L, expiresAt.getEpochSecond() - issuedAt.getEpochSecond());
    }

    @Test
    void getTokenLifetimeSeconds_shouldMatchJwtLifetime() {
        assertEquals(3600L, tokenProvider.getTokenLifetimeSeconds());
    }

    @Test
    void issuedAtAndExpiryComeFromTheTokenClock() {
        Instant now = Instant.parse("2026-10-12T08:00:00Z");
        TokenProvider fixed = new TokenProvider(
                encoder, new JwtProperties("test-issuer", "test-audience", 3600L), Clock.fixed(now, ZoneOffset.UTC));
        when(authentication.getAuthorities()).thenAnswer(invocation -> List.of());
        when(authentication.getName()).thenReturn("user@test.com");
        when(encoder.encode(any(JwtEncoderParameters.class)))
                .thenReturn(Jwt.withTokenValue("t")
                        .header("alg", "RS256")
                        .claim("scope", "")
                        .build());

        fixed.generateToken(authentication, null, 0);

        ArgumentCaptor<JwtEncoderParameters> captor = ArgumentCaptor.forClass(JwtEncoderParameters.class);
        verify(encoder).encode(captor.capture());
        assertEquals(now, captor.getValue().getClaims().getIssuedAt());
        assertEquals(now.plusSeconds(3600), captor.getValue().getClaims().getExpiresAt());
    }

    /** Raising the account's version or revoking the session then revokes this token too (#218). */
    @Test
    void theTokenVersionAndSessionGoIntoTheToken() {
        when(authentication.getAuthorities()).thenAnswer(invocation -> List.of());
        when(authentication.getName()).thenReturn("user@test.com");
        when(encoder.encode(any(JwtEncoderParameters.class)))
                .thenReturn(Jwt.withTokenValue("t")
                        .header("alg", "RS256")
                        .claim("scope", "")
                        .build());

        tokenProvider.generateToken(authentication, "sid-1", 7);

        ArgumentCaptor<JwtEncoderParameters> captor = ArgumentCaptor.forClass(JwtEncoderParameters.class);
        verify(encoder).encode(captor.capture());
        assertEquals(7, ((Number) captor.getValue().getClaims().getClaim(AccountTokenCheck.VERSION_CLAIM)).intValue());
        assertEquals("sid-1", captor.getValue().getClaims().getClaim(RefreshSessionService.SESSION_CLAIM));
    }

    /** The decoder checks exp against the system clock, so tokens must not follow a test's shop Clock. */
    @Test
    void tokensAreIssuedByTheSystemClockTheDecoderUses() {
        assertEquals(Clock.systemUTC(), TokenProvider.TOKEN_CLOCK);
    }
}
