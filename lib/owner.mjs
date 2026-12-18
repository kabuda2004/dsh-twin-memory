/**
 * 主人名默认值的单一入口。生产默认保留历史值以兼容既有测试与调用；
 * 新部署/公开导出可用环境变量 DSH_TWIN_OWNER_NAME 指定自己的 ownerName，不依赖硬编码。
 */
export const DEFAULT_OWNER_NAME = String(process.env.DSH_TWIN_OWNER_NAME || '').trim() || 'Owner';
export function isOwner(v, ownerName = DEFAULT_OWNER_NAME) {
  return typeof v === 'string' && v.trim().toLowerCase() === String(ownerName || DEFAULT_OWNER_NAME).trim().toLowerCase();
}
