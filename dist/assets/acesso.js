import {api, applications, canonicalUsername, isApp, notice, safeNext} from "./hub-common.js";

const $ = selector => document.querySelector(selector);
const query = new URLSearchParams(location.search);
const mode = query.get("modo");
const action = ({ativar: "activate", senha: "reset"})[mode] || "login";
const changing = action !== "login";
const lyvra = changing && query.get("sistema") === "lyvra";
const lyvraOrigin = "/espaco/?app=lyvra";
const form = $("#login");
const status = $("#notice");
const next = safeNext(query.get("next"));
const destination = new URL(next, location.origin);
const app = destination.pathname === "/espaco/" ? destination.searchParams.get("app") : null;
const requested = isApp(app) && app !== "central" ? applications[app].name : "";
const copy = {
  login: ["Área de acesso", "Entre com seu usuário do CEO Club Hub.", "Entrar"],
  activate: ["Ativar acesso", "Use o código de ativação entregue pelo suporte para criar sua senha.", "Ativar acesso"],
  reset: ["Criar nova senha", "Informe seu usuário e o código de recuperação entregue pelo suporte.", "Salvar nova senha"]
};
const [title, intro, button] = copy[action];
$("#title").textContent = lyvra ? title + " do LYVRA" : title;
$("#intro").textContent = lyvra ? "Use o código de oito dígitos enviado à caixa responsável pela sua unidade." : intro;
if (requested && !changing && query.get("sair") !== "1") {
  $("#intro").textContent = "Entre com seu usuário do CEO Club Hub para abrir o " + requested + ".";
  $("#contact").href = "/suporte/?novo=1&sistema=cc-one&categoria=acesso";
  $("#contact").textContent = "Ainda não tenho conta no Hub";
}
document.title = $("#title").textContent + " | CEO Club Hub";
$("#submit").textContent = button;
$("#recover").hidden = changing;
$("#activate").hidden = changing;
$("#back").hidden = !changing;
for (const anchor of document.querySelectorAll(".auth-options a")) {
  if (next === "/espaco/") continue;
  const url = new URL(anchor.href);
  url.searchParams.set("next", next);
  anchor.href = url;
}
if (changing) {
  form.elements.password.minLength = form.elements.confirmation.minLength = lyvra ? 8 : 6;
  form.elements.password.placeholder = lyvra ? "Pelo menos 8 caracteres" : "Pelo menos 6 caracteres";
  $("#code-field").hidden = $("#confirm-field").hidden = false;
  form.elements.code.required = form.elements.confirmation.required = true;
  form.elements.code.disabled = form.elements.confirmation.disabled = false;
  $("#password-label").textContent = "Nova senha";
  form.elements.password.autocomplete = "new-password";
  if (lyvra) {
    form.elements.username.placeholder = "seunome@lyvrafinanceiro";
    form.elements.code.inputMode = "numeric";
    form.elements.code.pattern = "[0-9]{8}";
    form.elements.code.maxLength = 8;
    $("#back").href = lyvraOrigin;
    $("#back").textContent = "Voltar ao LYVRA";
    $("#contact").href = "/suporte/?novo=1&sistema=lyrva";
  }
  $("#contact").href += "&categoria=" + (action === "activate" ? "ativacao_acesso" : "alteracao_senha");
}
if (query.get("feito") === "1" && !changing) notice(status, "Senha salva. Entre com sua nova senha.", true);
const signingOut = query.get("sair") === "1";
if (signingOut) {
  $("#title").textContent = "Sair do Hub";
  $("#intro").textContent = "Encerrar sua sessão em todos os aplicativos?";
  form.querySelectorAll("label").forEach(label => { label.hidden = true; label.querySelector("input").disabled = true; });
  $("#submit").textContent = "Sair de todos os aplicativos";
  $(".auth-options").replaceChildren(Object.assign(document.createElement("a"), {href:"/espaco/",textContent:"Voltar ao Hub"}));
}
if (!changing && !signingOut) api("session").then(({user}) => { if (user) location.replace(next); }).catch(() => {});

async function changeLyvraPassword(values) {
  const response = await fetch("/api/lyvra-credential", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: values.get("username").trim(),
      code: values.get("code").trim(),
      password: values.get("password"),
      type: action === "activate" ? "invite" : "recovery",
    }),
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.ok !== true) throw new Error(result?.error || "O LYVRA não confirmou a operação.");
  form.reset();
  notice(status, "Senha salva. Use sua conta do Hub para abrir o LYVRA.", true);
  form.replaceChildren(status, Object.assign(document.createElement("a"), {
    href: lyvraOrigin, textContent: "Entrar no LYVRA", className: "primary",
  }));
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if ($("#submit").disabled) return;
  if (signingOut) {
    $("#submit").disabled = true;
    try { await api("logout", {}); location.replace("/acesso/"); }
    catch (error) { notice(status, error.message); $("#submit").disabled = false; }
    return;
  }
  const values = new FormData(form);
  if (changing && values.get("password") !== values.get("confirmation")) {
    notice(status, "As senhas precisam ser iguais.");
    return form.elements.confirmation.focus();
  }
  $("#submit").disabled = true;
  notice(status, "");
  try {
    if (lyvra) {
      await changeLyvraPassword(values);
      return;
    }
    const body = {username: canonicalUsername(values.get("username")), password: values.get("password")};
    if (changing) body.code = values.get("code").trim();
    await api(action, body);
    form.reset();
    if (changing) {
      const params = new URLSearchParams({feito: "1"});
      if (next !== "/espaco/") params.set("next", next);
      location.replace("/acesso/?" + params);
    } else location.replace(next);
  } catch (error) {
    notice(status, error.message);
    $("#submit").disabled = false;
  }
});
