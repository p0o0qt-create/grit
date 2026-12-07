async function initLineIdAutoFill(lineIdInputEl, statusMessageEl) {
  if (!lineIdInputEl) return;

  const params = new URLSearchParams(window.location.search);
  const linkToken = params.get("lt");
  if (!linkToken) return;

  try {
    const res = await fetch(`/api/line-link-verify?lt=${encodeURIComponent(linkToken)}`);
    const data = await res.json();

    if (res.ok && data.ok && data.lineUserId) {
      lineIdInputEl.value = data.lineUserId;
      lineIdInputEl.readOnly = true; // 誤編集や書き換えを防止したい場合
      lineIdInputEl.dataset.lineLinkToken = linkToken;

      if (statusMessageEl) {
        statusMessageEl.textContent = "LINE IDを自動入力しました。必要事項を入力して登録してください。";
      }

      // ブラウザ履歴からトークンを消したい場合（任意）
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("lt");
      window.history.replaceState({}, "", cleanUrl.toString());
    } else if (statusMessageEl) {
      statusMessageEl.textContent = data.message || "LINE IDの自動入力に失敗しました。";
    }
  } catch (err) {
    console.error("Failed to verify LINE link token:", err);
  }
}