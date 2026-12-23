import type { Enterprise } from "./model";
import type { components } from "../generated/ai-acquisition";
import { csrfFromCookie } from "../acquisition/csrf";
export function createEnterpriseApi(fetcher: typeof fetch = fetch) {
  async function request(path: string, body?: unknown, key?: string): Promise<any> {
    const response = await fetcher(path, { method: body ? "POST" : "GET", credentials: "same-origin",
      headers: { accept: "application/json", ...(body ? { "content-type": "application/json", "x-csrf-token": csrfFromCookie(document.cookie), "Idempotency-Key": key! } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const raw = await response.text();
    let data: Record<string, any> | null = null;
    if (raw.trim()) {
      try {
        data = JSON.parse(raw) as Record<string, any>;
      } catch {
        data = null;
      }
    }
    if (!response.ok) {
      throw new Error(data?.message || data?.error?.message || `企业资料服务暂时不可用（HTTP ${response.status}）`);
    }
    if (!data || typeof data !== "object") {
      throw new Error("企业资料服务响应异常，请稍后重试");
    }
    return data;
  }
  return {
    async searchPublic(keyword: string, page: number): Promise<components["schemas"]["EnterpriseQueryPage"]> {
      return request(`/api/enterprise-query/gleif?${new URLSearchParams({ keyword, page: String(page) })}`);
    },
    async list(): Promise<Enterprise[]> {
      const data = await request("/api/tools/website-opportunities");
      if (!Array.isArray(data.opportunities)) throw new Error("企业数据响应格式不正确");
      return data.opportunities;
    },
    async join(item: Enterprise, key: string): Promise<string> {
      if (!item.tenantProspectId || !item.leadId) throw new Error("该企业尚未完成线索核验，暂不能加入客户池");
      const result = await request(`/api/prospects/${encodeURIComponent(item.tenantProspectId)}/convert-to-customer`, {
        operationCode: "convert_prospect_to_customer_v1", leadId: item.leadId, mode: "create_new"
      }, key);
      return result.customer.id;
    }
  };
}
