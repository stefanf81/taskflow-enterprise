package com.example.taskflow.notification;

import java.time.LocalDateTime;
import org.jspecify.annotations.Nullable;

record NotificationOutboxResponse(
        Long id,
        String recipient,
        @Nullable String type,
        String message,
        @Nullable LocalDateTime sentAt,
        String status,
        int retryCount) {
    public static NotificationOutboxResponse fromEntity(NotificationOutbox entity) {
        return new NotificationOutboxResponse(
                entity.getId(),
                entity.getRecipient(),
                entity.getType(),
                entity.isSensitive() ? "Verification message hidden." : entity.getMessage(),
                entity.getSentAt(),
                entity.getStatus(),
                entity.getRetryCount());
    }
}
