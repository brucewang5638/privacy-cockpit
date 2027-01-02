// 首页发出请求时账号页可能还在加载，挂载后只消费一次，避免切页重复打开。
const OPEN_ADD_EVENT = 'songsong:vault:open-add';
let pendingOpenAddModal = false;

export function requestOpenVaultAddModal(): void {
  pendingOpenAddModal = true;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_ADD_EVENT));
  }
}

export function subscribeVaultAddModal(open: () => void) {
  const consume = () => {
    pendingOpenAddModal = false;
    open();
  };
  window.addEventListener(OPEN_ADD_EVENT, consume);
  if (pendingOpenAddModal) consume();
  return () => window.removeEventListener(OPEN_ADD_EVENT, consume);
}
