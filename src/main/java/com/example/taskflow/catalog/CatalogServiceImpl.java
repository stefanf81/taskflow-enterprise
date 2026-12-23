package com.example.taskflow.catalog;

import com.example.taskflow.catalog.internal.ServiceItemRepository;
import com.example.taskflow.core.ConflictException;
import com.example.taskflow.core.ResourceNotFoundException;
import java.util.List;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cache.annotation.Cacheable;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
@Transactional
class CatalogServiceImpl implements CatalogService {

    private static final Logger logger = LoggerFactory.getLogger(CatalogServiceImpl.class);

    private final ServiceItemRepository repository;
    private final ApplicationEventPublisher events;

    public CatalogServiceImpl(ServiceItemRepository repository, ApplicationEventPublisher events) {
        this.repository = repository;
        this.events = events;
    }

    @Override
    @Transactional(readOnly = true)
    @Cacheable(value = "services", sync = true)
    public List<ServiceItemResponse> getAllServices() {
        return repository.findAllProjectedBy();
    }

    /** Not {@code sync}, and never stored: storing can wait for a running load as well (in-memory cache). */
    @Override
    @Transactional(readOnly = true)
    @Cacheable(value = "services", unless = "true")
    public List<ServiceItemResponse> getAllServicesWithoutWaiting() {
        return repository.findAllProjectedBy();
    }

    @Override
    @Transactional(readOnly = true)
    public ServiceItemResponse getServiceById(Long id) {
        ServiceItem item = repository
                .findById(id)
                .filter(ServiceItem::isActive)
                .orElseThrow(() -> new ResourceNotFoundException("Service not found with id: " + id));
        return ServiceItemResponse.fromEntity(item);
    }

    /**
     * Creates a service. Names are unique case-insensitively (V32): a clash with an active service
     * answers 409; a clash with a RETIRED service reactivates that row with the new details instead,
     * so a retired name is not lost forever.
     */
    @Override
    public ServiceItemResponse createService(ServiceItemRequest request) {
        String name = request.name().trim();
        Optional<ServiceItem> sameName = repository.findByNameIgnoreCase(name);
        if (sameName.isPresent()) {
            ServiceItem existing = sameName.get();
            if (existing.isActive()) {
                throw nameConflict(name);
            }
            apply(existing, name, request);
            existing.setActive(true);
            events.publishEvent(new CatalogChangedEvent(true));
            return ServiceItemResponse.fromEntity(repository.saveAndFlush(existing));
        }

        ServiceItem item = new ServiceItem();
        apply(item, name, request);
        events.publishEvent(new CatalogChangedEvent(true));
        return ServiceItemResponse.fromEntity(repository.save(item));
    }

    @Override
    public ServiceItemResponse updateService(Long id, ServiceItemRequest request) {
        ServiceItem item = repository
                .findById(id)
                .filter(ServiceItem::isActive)
                .orElseThrow(() -> new ResourceNotFoundException("Service not found with id: " + id));
        if (request.version() != null && request.version() != item.getVersion()) {
            throw new ConflictException(
                    "Someone else changed this service. Open it again to edit the current version.");
        }

        String name = request.name().trim();
        if (repository.existsByNameIgnoreCaseAndIdNot(name, id)) {
            throw nameConflict(name);
        }
        boolean availabilityChanged = !java.util.Objects.equals(item.getDurationMinutes(), request.durationMinutes())
                || !item.getName().equals(name);
        apply(item, name, request);
        events.publishEvent(new CatalogChangedEvent(availabilityChanged));

        // Flushed, so the response carries the new version.
        return ServiceItemResponse.fromEntity(repository.saveAndFlush(item));
    }

    /**
     * Deletes a service that no appointment references; otherwise RETIRES it ({@code active=false})
     * because {@code fk_appointment_service} forbids removing history. Either way the caller sees 204.
     */
    @Override
    public void deleteService(Long id) {
        ServiceItem item = repository
                .findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Service not found with id: " + id));
        if (repository.countAppointmentsReferencing(id) > 0) {
            if (item.isActive()) {
                item.setActive(false);
                repository.save(item);
                events.publishEvent(new CatalogChangedEvent(true));
                logger.info("Service id={} has appointments; retired instead of deleted", id);
            }
            return;
        }
        repository.delete(item);
        events.publishEvent(new CatalogChangedEvent(true));
    }

    @Override
    @Transactional(readOnly = true)
    public List<ServiceItemResponse> getRetiredServices() {
        return repository.findRetiredProjectedBy();
    }

    /**
     * Reactivates a retired service. Its name cannot clash with an active one: V32 keeps
     * {@code lower(name)} unique across active and retired rows alike.
     */
    @Override
    public ServiceItemResponse restoreService(Long id) {
        ServiceItem item = repository
                .findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Service not found with id: " + id));
        if (!item.isActive()) {
            item.setActive(true);
            item = repository.saveAndFlush(item);
            events.publishEvent(new CatalogChangedEvent(true));
            logger.info("Service id={} restored", id);
        }
        return ServiceItemResponse.fromEntity(item);
    }

    /**
     * Public module API for cross-module lookups by display name. Delegates to
     * the module-private repository so callers never depend on
     * {@code catalog.internal.ServiceItemRepository} (Spring Modulith boundary).
     * Only ACTIVE services are returned, so a retired service cannot be booked.
     */
    @Override
    @Transactional(readOnly = true)
    public Optional<ServiceItem> findServiceByName(String name) {
        return repository.findByNameAndActiveTrue(name);
    }

    private static void apply(ServiceItem item, String name, ServiceItemRequest request) {
        item.setName(name);
        item.setPrice(request.price());
        item.setDurationMinutes(request.durationMinutes());
        item.setCategory(request.category());
        item.setDescription(request.description());
    }

    private static ResponseStatusException nameConflict(String name) {
        return new ResponseStatusException(
                HttpStatus.CONFLICT,
                "A service named '" + name.replace("\n", "").replace("\r", "") + "' already exists.");
    }
}
