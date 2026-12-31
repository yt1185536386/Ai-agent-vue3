import http from '../http'
import type { ApiResponse } from '../http'
import type { Channel, ChannelPayload } from '../types'

/** 仓库(渠道)管理 */
export const channelApi = {
  list: () => http.get<ApiResponse<Channel[]>>('/api/channels'),
  create: (data: ChannelPayload) => http.post('/api/channels', data),
  update: (id: string, data: ChannelPayload) => http.put(`/api/channels/${id}`, data),
  changeStatus: (id: string, status: number) => http.put(`/api/channels/${id}/status`, { status }),
  remove: (id: string) => http.delete(`/api/channels/${id}`),
  /** 已安装的协议适配器,新增厂商 Bean 后自动出现在管理端 */
  formats: () => http.get<ApiResponse<string[]>>('/api/channels/formats'),
  /** 通过对应协议适配器获取上游模型列表 */
  fetchModels: (data: { baseUrl: string; apiKey: string; authType?: string; upstreamFormat?: string }) =>
    http.post<ApiResponse<string[]>>('/api/channels/fetch-models', data),
}
