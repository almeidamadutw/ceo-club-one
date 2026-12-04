const appId = "1609781340894846";
const configurationId = "986805407042470";
const coexistenceEvent = "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING";
const metaOrigins = new Set(["https://www.facebook.com", "https://web.facebook.com"]);
let sdkPromise;

export function loadMeta() {
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://connect.facebook.net/pt_BR/sdk.js";
    script.async = true;
    const timer = window.setTimeout(failed, 12000);
    function failed() {
      clearTimeout(timer);
      script.remove();
      reject(new Error("Não foi possível carregar o cadastro da Meta."));
    }
    script.addEventListener("error", failed, {once: true});
    script.addEventListener("load", () => {
      if (!window.FB?.init || !window.FB?.login) return failed();
      clearTimeout(timer);
      try {
        window.FB.init({appId, autoLogAppEvents: false, xfbml: false, version: "v25.0"});
        resolve(window.FB);
      } catch {
        failed();
      }
    }, {once: true});
    document.head.append(script);
  }).catch(error => {
    sdkPromise = undefined;
    throw error;
  });
  return sdkPromise;
}

export function openMeta(sdk, abortSignal) {
  return new Promise((resolve, reject) => {
    let code;
    let session;
    let settled = false;
    const timer = window.setTimeout(() => finish(new Error("O cadastro foi interrompido. Abra a Meta novamente.")), 300000);
    function onAbort() {
      finish(new Error("Cadastro cancelado."));
    }
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      abortSignal.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve({code, session});
    }
    function completeIfReady() {
      if (code && session) finish();
    }
    function onMessage(event) {
      if (!metaOrigins.has(event.origin)) return;
      let message = event.data;
      if (typeof message === "string") {
        try { message = JSON.parse(message); } catch { return; }
      }
      if (message?.type !== "WA_EMBEDDED_SIGNUP") return;
      if (message.event === "CANCEL") return finish(new Error("Cadastro cancelado na Meta."));
      if (message.event === "ERROR") return finish(new Error("A Meta interrompeu o cadastro. Confira a configuração do aplicativo."));
      if (message.event === "FINISH") return finish(new Error("A Meta não confirmou a coexistência com o WhatsApp Business no celular."));
      const id = message.data?.waba_id;
      if (message.event !== coexistenceEvent || typeof id !== "string" || !/^\d{6,30}$/.test(id)) return;
      const phone = message.data?.phone_number_id;
      session = {event: coexistenceEvent, waba_id: id};
      if (typeof phone === "string" && /^\d{6,30}$/.test(phone)) session.phone_number_id = phone;
      completeIfReady();
    }
    if (abortSignal.aborted) return onAbort();
    abortSignal.addEventListener("abort", onAbort, {once: true});
    window.addEventListener("message", onMessage);
    try {
      sdk.login(response => {
        code = response?.authResponse?.code;
        if (!code) return finish(new Error("O cadastro da Meta foi fechado antes da confirmação."));
        completeIfReady();
      }, {
        config_id: configurationId,
        response_type: "code",
        override_default_response_type: true,
        extras: {setup: {}, featureType: "whatsapp_business_app_onboarding", sessionInfoVersion: "3"},
      });
    } catch {
      finish(new Error("Não foi possível abrir o cadastro da Meta."));
    }
  });
}
