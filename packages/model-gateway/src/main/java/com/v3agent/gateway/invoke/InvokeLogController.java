package com.v3agent.gateway.invoke;

import com.v3agent.gateway.auth.RequirePermission;
import com.v3agent.gateway.common.ApiResponse;
import jakarta.persistence.criteria.Predicate;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;

/** 调用日志查询 */
@RestController
@RequestMapping("/api/logs")
@RequirePermission("log:view")
@RequiredArgsConstructor
public class InvokeLogController {

    private final InvokeLogRepository logRepository;

    @GetMapping
    public ApiResponse<List<InvokeLogEntity>> page(
            @RequestParam(required = false) String username,
            @RequestParam(required = false) String model,
            @RequestParam(required = false) Integer status,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) LocalDateTime start,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) LocalDateTime end,
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "20") int size) {
        Specification<InvokeLogEntity> spec = (root, q, cb) -> {
            List<Predicate> ps = new ArrayList<>();
            if (username != null && !username.isBlank()) {
                ps.add(cb.like(root.get("username"), "%" + username + "%"));
            }
            if (model != null && !model.isBlank()) {
                ps.add(cb.like(root.get("model"), "%" + model + "%"));
            }
            if (status != null) {
                ps.add(cb.equal(root.get("status"), status));
            }
            if (start != null) {
                ps.add(cb.greaterThanOrEqualTo(root.get("createdAt"), start));
            }
            if (end != null) {
                ps.add(cb.lessThanOrEqualTo(root.get("createdAt"), end));
            }
            return cb.and(ps.toArray(new Predicate[0]));
        };
        Page<InvokeLogEntity> result = logRepository.findAll(spec,
                PageRequest.of(Math.max(page - 1, 0), Math.min(size, 200),
                        Sort.by(Sort.Direction.DESC, "createdAt")));
        return ApiResponse.page(result.getContent(), result.getTotalElements(), "分页查询调用日志成功");
    }

    /**
     * 成本汇总(计费报表): 时间窗内按用户/模型两个维度聚合成本。
     * cost 为调用时按渠道单价计算的快照(元,6 位小数),渠道调价不影响历史账单;
     * 单价在渠道管理中维护(priceInputPerMillion / priceOutputPerMillion,0 = 不计费)。
     */
    @GetMapping("/cost-summary")
    public ApiResponse<java.util.Map<String, Object>> costSummary(
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) LocalDateTime start,
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) LocalDateTime end) {
        java.util.Map<String, Object> body = new java.util.LinkedHashMap<>();
        body.put("totalCost", logRepository.totalCost(start, end));
        body.put("byUser", logRepository.costByUser(start, end));
        body.put("byModel", logRepository.costByModel(start, end));
        return ApiResponse.ok(body, "成本汇总查询成功");
    }
}
