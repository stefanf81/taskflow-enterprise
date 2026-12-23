package com.example.taskflow.catalog;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.responses.ApiResponses;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.util.List;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/catalog")
@Tag(name = "Service Catalog", description = "Operations for managing shop services and pricing")
class CatalogController {

    private final CatalogService catalogService;

    public CatalogController(CatalogService catalogService) {
        this.catalogService = catalogService;
    }

    @GetMapping
    @Operation(summary = "Get all services (Public Access)")
    @ApiResponse(responseCode = "200", description = "List of all services returned")
    public ResponseEntity<List<ServiceItemResponse>> getAllServices() {
        // Both clients refresh this list after admin writes. Their application caches cannot
        // invalidate a still-fresh browser/native HTTP cache; revalidate it using the ETag.
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache().cachePublic())
                .body(catalogService.getAllServices());
    }

    @GetMapping("/retired")
    @Operation(
            summary = "Get the retired services (Admin Access)",
            description = "Services that still have appointments were retired instead of deleted. They are not "
                    + "bookable and are not in the public list until restored.")
    @ApiResponse(responseCode = "200", description = "List of retired services returned")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<List<ServiceItemResponse>> getRetiredServices() {
        // Admin-only and changes on every retire/restore: revalidate, never share with a CDN.
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache().cachePrivate())
                .body(catalogService.getRetiredServices());
    }

    @GetMapping("/{id}")
    @Operation(summary = "Get a specific service by ID")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "200", description = "Service found and returned"),
                @ApiResponse(responseCode = "404", description = "Service not found")
            })
    public ResponseEntity<ServiceItemResponse> getServiceById(
            @Parameter(description = "Service database ID") @PathVariable Long id) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache().cachePublic())
                .body(catalogService.getServiceById(id));
    }

    @PostMapping
    @Operation(summary = "Create a new service (Admin Access)")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "201", description = "Service created successfully"),
                @ApiResponse(responseCode = "400", description = "Invalid service data"),
                @ApiResponse(responseCode = "409", description = "A service with that name exists")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ServiceItemResponse> createService(@Valid @RequestBody ServiceItemRequest request) {
        return new ResponseEntity<>(catalogService.createService(request), HttpStatus.CREATED);
    }

    @PutMapping("/{id}")
    @Operation(summary = "Update a service (Admin Access)")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "200", description = "Service updated successfully"),
                @ApiResponse(responseCode = "400", description = "Invalid service data"),
                @ApiResponse(responseCode = "404", description = "Service not found"),
                @ApiResponse(
                        responseCode = "409",
                        description = "A service with that name exists, or someone else changed this one")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ServiceItemResponse> updateService(
            @Parameter(description = "Service database ID") @PathVariable Long id,
            @Valid @RequestBody ServiceItemRequest request) {
        return ResponseEntity.ok(catalogService.updateService(id, request));
    }

    @PostMapping("/{id}/restore")
    @Operation(summary = "Restore a retired service (Admin Access)")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "200", description = "Service is active again"),
                @ApiResponse(responseCode = "404", description = "Service not found")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ServiceItemResponse> restoreService(
            @Parameter(description = "Service database ID") @PathVariable Long id) {
        return ResponseEntity.ok(catalogService.restoreService(id));
    }

    @DeleteMapping("/{id}")
    @Operation(summary = "Delete a service (Admin Access)")
    @ApiResponses(
            value = {
                @ApiResponse(responseCode = "204", description = "Service deleted successfully"),
                @ApiResponse(responseCode = "404", description = "Service not found")
            })
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<Void> deleteService(@Parameter(description = "Service database ID") @PathVariable Long id) {
        catalogService.deleteService(id);
        return ResponseEntity.noContent().build();
    }
}
