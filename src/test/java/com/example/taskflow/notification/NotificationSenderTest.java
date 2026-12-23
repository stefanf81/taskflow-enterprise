package com.example.taskflow.notification;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

import com.example.taskflow.notification.internal.NotificationOutboxRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.mail.MailSendException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

@ExtendWith(MockitoExtension.class)
class NotificationSenderTest {

    private static final LocalDateTime SENT_AT = LocalDateTime.of(2031, 3, 10, 10, 0);
    private static final Instant NOW = SENT_AT.toInstant(ZoneOffset.UTC);
    private static final Instant CLAIMED_AT = NOW.minusSeconds(5);
    private static final String WORKER = "relay-1";

    @Mock
    private NotificationOutboxRepository outboxRepository;

    /** The real sendAll, which calls the mocked send per message. */
    @Mock(answer = org.mockito.Answers.CALLS_REAL_METHODS)
    private NotificationGateway gateway;

    @Mock
    private PlatformTransactionManager transactions;

    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private NotificationSender sender;
    private NotificationOutbox outbox;
    private NotificationSender.Claim claim;

    @BeforeEach
    void setUp() {
        outbox = new NotificationOutbox(
                "john.doe@example.com",
                "EMAIL",
                "Subject: Appointment APPROVED - Dear John, your appointment has been APPROVED.",
                SENT_AT,
                "PROCESSING");
        outbox.setId(1L);
        outbox.setClaimedBy(WORKER);
        outbox.setClaimedAt(CLAIMED_AT);
        claim = new NotificationSender.Claim(1L, WORKER, CLAIMED_AT);
        when(transactions.getTransaction(any())).thenAnswer(invocation -> new SimpleTransactionStatus());
        sender = new NotificationSender(
                outboxRepository, gateway, Clock.fixed(NOW, ZoneOffset.UTC), transactions, meters);
    }

    @Test
    void processMarksClaimedRowAsSentWithConditionalUpdate() {
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));
        when(outboxRepository.markSentIfClaimed(1L, WORKER, CLAIMED_AT)).thenReturn(1);

        sender.process(List.of(claim));

        verify(gateway).send(new NotificationGateway.Message(1L, outbox.getRecipient(), "EMAIL", outbox.getMessage()));
        verify(outboxRepository).markSentIfClaimed(1L, WORKER, CLAIMED_AT);
        verify(outboxRepository, never()).save(any());
        verify(outboxRepository, never()).markFailedIfClaimed(anyLong(), anyString(), any(), anyInt(), any());
        verify(transactions, times(2)).commit(any());
    }

    @Test
    void batchRecordsSentAndFailedPerRowFromOneGatewayCall() {
        NotificationOutbox second = claimedRow(2L);
        NotificationOutbox lost = claimedRow(3L);
        lost.setClaimedBy("another-worker");
        when(outboxRepository.findAllById(List.of(1L, 2L, 3L))).thenReturn(List.of(outbox, second, lost));
        when(gateway.sendAll(anyList())).thenReturn(Map.of(2L, new MailSendException("mailbox full")));
        when(outboxRepository.markSentIfClaimed(anyLong(), anyString(), any())).thenReturn(1);
        when(outboxRepository.markFailedIfClaimed(anyLong(), anyString(), any(), anyInt(), any()))
                .thenReturn(1);

        int accepted = sender.process(List.of(
                claim,
                new NotificationSender.Claim(2L, WORKER, CLAIMED_AT),
                new NotificationSender.Claim(3L, WORKER, CLAIMED_AT)));

        // Only row 1 was accepted: row 2 was rejected, row 3 never sent.
        assertEquals(1, accepted);

        // One call for both rows this worker still owns; the row claimed elsewhere is not sent.
        verify(gateway)
                .sendAll(List.of(
                        new NotificationGateway.Message(1L, outbox.getRecipient(), "EMAIL", outbox.getMessage()),
                        new NotificationGateway.Message(2L, second.getRecipient(), "EMAIL", second.getMessage())));
        verify(gateway, never()).send(any());
        verify(outboxRepository).markSentIfClaimed(1L, WORKER, CLAIMED_AT);
        verify(outboxRepository).markFailedIfClaimed(eq(2L), eq(WORKER), eq(CLAIMED_AT), eq(1), any());
        verify(outboxRepository, never()).markSentIfClaimed(eq(3L), any(), any());
        verify(outboxRepository, never()).markFailedIfClaimed(eq(3L), any(), any(), anyInt(), any());
    }

    @Test
    void batchCountsEveryRowAsFailedWhenTheGatewayItselfThrows() {
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));
        when(gateway.sendAll(anyList())).thenThrow(new IllegalStateException("gateway broken"));
        when(outboxRepository.markFailedIfClaimed(anyLong(), anyString(), any(), anyInt(), any()))
                .thenReturn(1);

        assertEquals(0, sender.process(List.of(claim)));

        verify(outboxRepository).markFailedIfClaimed(eq(1L), eq(WORKER), eq(CLAIMED_AT), eq(1), any());
    }

    @Test
    void batchReportsNothingSentWhenEveryClaimWasLost() {
        outbox.setClaimedBy("another-worker");
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));

        // The relay must not read this as the mail server being reachable again.
        assertEquals(0, sender.process(List.of(claim)));
        verifyNoInteractions(gateway);
    }

    @Test
    void batchRecordsTheRemainingOutcomesWhenOneWriteFails() {
        NotificationOutbox second = claimedRow(2L);
        when(outboxRepository.findAllById(List.of(1L, 2L))).thenReturn(List.of(outbox, second));
        when(gateway.sendAll(anyList())).thenReturn(Map.of());
        when(outboxRepository.markSentIfClaimed(1L, WORKER, CLAIMED_AT))
                .thenThrow(new org.springframework.dao.QueryTimeoutException("db slow"));
        when(outboxRepository.markSentIfClaimed(2L, WORKER, CLAIMED_AT)).thenReturn(1);

        assertThrows(
                org.springframework.dao.QueryTimeoutException.class,
                () -> sender.process(List.of(claim, new NotificationSender.Claim(2L, WORKER, CLAIMED_AT))));

        // The delivered second row is still marked SENT, so stale-claim recovery cannot resend it.
        verify(outboxRepository).markSentIfClaimed(2L, WORKER, CLAIMED_AT);
    }

    /**
     * The mail server was never reached: the claims go back to PENDING with their retry count
     * unchanged, a message that could not be built still counts, and the outage is rethrown so the
     * relay pauses.
     */
    @Test
    void batchReturnsClaimsWithoutAnAttemptWhenTheTransportIsUnavailable() {
        NotificationOutbox second = claimedRow(2L);
        NotificationOutbox unbuildable = claimedRow(3L);
        when(outboxRepository.findAllById(List.of(1L, 2L, 3L))).thenReturn(List.of(outbox, second, unbuildable));
        TransportUnavailableException outage = new TransportUnavailableException(
                new MailSendException("Mail server connection failed"),
                Map.of(3L, new IllegalArgumentException("header injection")));
        when(gateway.sendAll(anyList())).thenThrow(outage);
        when(outboxRepository.markFailedIfClaimed(anyLong(), anyString(), any(), anyInt(), any()))
                .thenReturn(1);

        TransportUnavailableException thrown = assertThrows(
                TransportUnavailableException.class,
                () -> sender.process(List.of(
                        claim,
                        new NotificationSender.Claim(2L, WORKER, CLAIMED_AT),
                        new NotificationSender.Claim(3L, WORKER, CLAIMED_AT))));

        assertSame(outage, thrown);
        verify(outboxRepository).releaseIfClaimed(1L, WORKER, CLAIMED_AT);
        verify(outboxRepository).releaseIfClaimed(2L, WORKER, CLAIMED_AT);
        verify(outboxRepository, never()).releaseIfClaimed(eq(3L), any(), any());
        verify(outboxRepository).markFailedIfClaimed(eq(3L), eq(WORKER), eq(CLAIMED_AT), eq(1), any());
        verify(outboxRepository, never()).markFailedIfClaimed(eq(1L), any(), any(), anyInt(), any());
        verify(outboxRepository, never()).markSentIfClaimed(anyLong(), any(), any());
    }

    private NotificationOutbox claimedRow(long id) {
        NotificationOutbox row =
                new NotificationOutbox("row" + id + "@example.com", "EMAIL", "m" + id, SENT_AT, "PROCESSING");
        row.setId(id);
        row.setClaimedBy(WORKER);
        row.setClaimedAt(CLAIMED_AT);
        return row;
    }

    @Test
    void processIncrementsRetryCountAndSchedulesBackoffWhenSmtpFails() {
        outbox.setRetryCount(2);
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));
        doThrow(new MailSendException("SMTP unavailable")).when(gateway).send(any());
        when(outboxRepository.markFailedIfClaimed(anyLong(), anyString(), any(), anyInt(), any()))
                .thenReturn(1);

        sender.process(List.of(claim));

        verify(outboxRepository).markFailedIfClaimed(1L, WORKER, CLAIMED_AT, 3, NOW.plusSeconds(120));
        verify(outboxRepository, never()).markSentIfClaimed(anyLong(), anyString(), any());
    }

    @Test
    void unexpectedGatewayExceptionIsRecordedAsFailureNotLeftProcessing() {
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));
        doThrow(new IllegalStateException("gateway exploded")).when(gateway).send(any());
        when(outboxRepository.markFailedIfClaimed(anyLong(), anyString(), any(), anyInt(), any()))
                .thenReturn(1);

        sender.process(List.of(claim));

        verify(outboxRepository).markFailedIfClaimed(1L, WORKER, CLAIMED_AT, 1, NOW.plusSeconds(30));
    }

    @Test
    void retryCountIsCappedAtTheCheckConstraint() {
        outbox.setRetryCount(10);
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));
        doThrow(new MailSendException("offline")).when(gateway).send(any());
        when(outboxRepository.markFailedIfClaimed(anyLong(), anyString(), any(), anyInt(), any()))
                .thenReturn(1);

        sender.process(List.of(claim));

        verify(outboxRepository).markFailedIfClaimed(eq(1L), eq(WORKER), eq(CLAIMED_AT), eq(10), any());
        assertEquals(1, meters.counter("taskflow.notification.abandoned").count(), "given up: an alert can fire");
    }

    @Test
    void processDoesNotSendWhenRowWasReclaimedByAnotherWorker() {
        outbox.setClaimedBy("relay-2");
        outbox.setClaimedAt(NOW);
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));

        sender.process(List.of(claim));

        verifyNoInteractions(gateway);
        verify(outboxRepository, never()).markSentIfClaimed(anyLong(), anyString(), any());
        verify(outboxRepository, never()).markFailedIfClaimed(anyLong(), anyString(), any(), anyInt(), any());
    }

    @Test
    void processDoesNotSendWhenRowIsNoLongerProcessing() {
        outbox.setStatus("PENDING");
        outbox.setClaimedBy(null);
        outbox.setClaimedAt(null);
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));

        sender.process(List.of(claim));

        verifyNoInteractions(gateway);
        verify(outboxRepository, never()).markSentIfClaimed(anyLong(), anyString(), any());
    }

    @Test
    void malformedClaimCannotSend() {
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));
        sender.process(List.of(new NotificationSender.Claim(1L, WORKER, null)));
        sender.process(List.of(new NotificationSender.Claim(1L, null, CLAIMED_AT)));
        verifyNoInteractions(gateway);
    }

    @Test
    void lateOutcomeOfAReclaimedRowIsDiscardedNotRethrown() {
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));
        when(outboxRepository.markSentIfClaimed(1L, WORKER, CLAIMED_AT)).thenReturn(0);

        assertDoesNotThrow(() -> sender.process(List.of(claim)));
        verify(outboxRepository, never()).save(any());
    }

    @Test
    void processPropagatesRepositoryFailureForStaleClaimRecovery() {
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));
        when(outboxRepository.markSentIfClaimed(anyLong(), anyString(), any()))
                .thenThrow(new RuntimeException("db error"));

        assertThrows(RuntimeException.class, () -> sender.process(List.of(claim)));
        verify(transactions).rollback(any());
    }

    @Test
    void processSkipsAMissingRow() {
        when(outboxRepository.findAllById(List.of(99L))).thenReturn(List.of());
        sender.process(List.of(new NotificationSender.Claim(99L, WORKER, CLAIMED_AT)));
        verifyNoInteractions(gateway);
        verify(outboxRepository, never()).markSentIfClaimed(anyLong(), anyString(), any());
    }

    @Test
    void gatewayReceivesAnImmutableSnapshotNotTheManagedEntity() {
        when(outboxRepository.findAllById(List.of(1L))).thenReturn(List.of(outbox));
        doAnswer(invocation -> {
                    NotificationGateway.Message snapshot = invocation.getArgument(0);
                    outbox.setRecipient("changed@example.com");
                    outbox.setMessage("changed");
                    assertEquals("john.doe@example.com", snapshot.recipient());
                    assertTrue(snapshot.content().startsWith("Subject: Appointment APPROVED"));
                    return null;
                })
                .when(gateway)
                .send(any());
        sender.process(List.of(claim));
    }
}
