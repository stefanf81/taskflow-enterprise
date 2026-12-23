package com.example.taskflow.catalog;

import java.math.BigDecimal;
import org.jspecify.annotations.Nullable;

public record ServiceItemResponse(
        Long id,
        String name,
        BigDecimal price,
        Integer durationMinutes,
        String category,
        // Omitted from the JSON when null (spring.jackson.default-property-inclusion=non_null).
        @Nullable String description,

        // Send it back with an edit. Omitted for a list cached before the field existed.
        @Nullable Long version) {
    public static ServiceItemResponse fromEntity(ServiceItem item) {
        return new ServiceItemResponse(
                item.getId(),
                item.getName(),
                item.getPrice(),
                item.getDurationMinutes(),
                item.getCategory(),
                item.getDescription(),
                item.getVersion());
    }
}
