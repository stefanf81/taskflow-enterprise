/**
 * Notification outbox: listens to appointment events (and auth's registration-for-an-existing-account
 * event) and sends the e-mails.
 */
@ApplicationModule(allowedDependencies = {"appointment", "auth", "core"})
package com.example.taskflow.notification;

import org.springframework.modulith.ApplicationModule;
