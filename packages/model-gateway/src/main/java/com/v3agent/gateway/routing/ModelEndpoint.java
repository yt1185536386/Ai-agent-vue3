package com.v3agent.gateway.routing;

import com.v3agent.gateway.repo.ChannelEntity;

/**
 * 路由层的最小调度单元:一个渠道中的一个逻辑模型。
 * 渠道可以承载多个模型,同一模型也可以存在于多个渠道,二者不能混为一谈。
 */
public record ModelEndpoint(ChannelEntity channel, String model) {

    public String id() {
        return channel.getId() + ":" + model;
    }
}
