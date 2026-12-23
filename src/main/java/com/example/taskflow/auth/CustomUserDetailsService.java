package com.example.taskflow.auth;

import com.example.taskflow.auth.internal.UserRepository;
import java.util.Locale;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.stereotype.Service;

@Service
class CustomUserDetailsService implements UserDetailsService {

    private final UserRepository userRepository;

    public CustomUserDetailsService(UserRepository userRepository) {
        this.userRepository = userRepository;
    }

    @Override
    public UserDetails loadUserByUsername(String email) throws UsernameNotFoundException {
        // Lower-cased as LoginAttemptLimiter counts it: PostgreSQL's lower() maps some letters
        // differently, and a spelling only the lookup equates would get its own failure counter.
        AppUser user = userRepository
                .findByEmailIgnoreCase(email.toLowerCase(Locale.ROOT))
                .orElseThrow(() -> new UsernameNotFoundException("User not found with email: " + email));

        return new AccountUserDetails(user);
    }
}
