package com.example.taskflow.notification;

import jakarta.mail.AuthenticationFailedException;
import jakarta.mail.MessagingException;
import jakarta.mail.Transport;
import org.springframework.mail.javamail.JavaMailSenderImpl;

/**
 * Reports a refused login like any other failed connection. {@link JavaMailSenderImpl} reconnects
 * when the server drops the session in the middle of a batch; for a failed reconnect it lists exactly
 * the messages it could not send, but a refused login it throws as a {@code MailAuthenticationException}
 * that says nothing about the messages already accepted. Those were then sent again on every run, with
 * no attempt counted, for as long as the login was refused.
 */
class BatchMailSender extends JavaMailSenderImpl {

    @Override
    protected Transport connectTransport() throws MessagingException {
        try {
            return super.connectTransport();
        } catch (AuthenticationFailedException e) {
            throw new MessagingException("Mail server refused the login", e);
        }
    }
}
