/**
 * URL クエリまたはハッシュから lineLinkToken (`lt`) を抽出する
 */
function extractLineLinkToken() {
  const searchParams = new URLSearchParams(window.location.search);
  if (searchParams.get("lt")) {
    return searchParams.get("lt");
  }

  // #register?lt=... のようなハッシュ内クエリにも対応
  const hash = window.location.hash || "";
  const qIndex = hash.indexOf("?");
  if (qIndex !== -1) {
    const hashParams = new URLSearchParams(hash.slice(qIndex + 1));
    if (hashParams.get("lt")) {
      return hashParams.get("lt");
    }
  }

  return "";
}

/**
 * URL から `lt` パラメータを取り除き、現在のパス/ハッシュは維持する
 */
function stripLinkTokenFromUrl() {
  const url = new URL(window.location.href);
  url.searchParams.delete("lt");

  if (url.hash.includes("?")) {
    const [hashRoute, hashQuery] = url.hash.split("?");
    const hp = new URLSearchParams(hashQuery);
    hp.delete("lt");
    const nextQuery = hp.toString();
    url.hash = nextQuery ? `${hashRoute}?${nextQuery}` : hashRoute;
  }

  window.history.replaceState({}, "", url.toString());
}

/**
 * SPA の新規登録画面表示時に呼び出す初期化処理
 */
async function handleSpaRegisterLineAutoFill({
  lineIdInput,
  statusEl,
  linkTokenInput, // hidden input などがある場合（任意）
}) {
  const token = extractLineLinkToken();
  if (!token || !lineIdInput) return;

  stripLinkTokenFromUrl();

  if (statusEl) {
    statusEl.textContent = "LINE IDを確認しています...";
  }

  try {
    const res = await fetch(`/api/line-link-verify?lt=${encodeURIComponent(token)}`);
    const data = await res.json();

    if (res.ok && data.ok && data.lineUserId) {
      lineIdInput.value = data.lineUserId;
      lineIdInput.readOnly = true;
      lineIdInput.dispatchEvent(new Event("input", { bubbles: true }));
      lineIdInput.dispatchEvent(new Event("change", { bubbles: true }));

      if (linkTokenInput) {
        linkTokenInput.value = token;
      }

      if (statusEl) {
        statusEl.textContent = "LINE IDを自動入力しました。必要事項を入力して登録してください。";
      }
    } else if (statusEl) {
      statusEl.textContent =
        data.message || "リンクの有効期限が切れているため、手動入力または再案内をご利用ください。";
    }
  } catch (error) {
    console.error("SPA LINE auto-fill error:", error);
    if (statusEl) {
      statusEl.textContent = "LINE IDの自動入力中に通信エラーが発生しました。";
    }
  }
}

/**
 * アプリ起動時・ルート変更時のフック例
 */
function initSpaLineRegistration(navigateToView) {
  const token = extractLineLinkToken();
  if (!token) return;

  // 新規登録画面へ遷移（既存アプリの画面切替関数に合わせる）
  if (typeof navigateToView === "function") {
    navigateToView("register");
  }

  // DOM 描画後に自動入力を実行
  requestAnimationFrame(() => {
    handleSpaRegisterLineAutoFill({
      lineIdInput: document.getElementById("register-line-user-id"),
      statusEl: document.getElementById("register-line-status"),
      linkTokenInput: document.getElementById("register-line-link-token"),
    });
  });
}