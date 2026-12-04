import {element, link, notice} from "../hub-common.js";
import {button, section} from "./controls.js";

const categories = {
  material: "Material", reuniao: "Reunião", atividade: "Atividade", pdf: "PDF", video: "Vídeo", link: "Link", outro: "Outro",
};
const destinations = {geral: "Todos os mentorados", mentorado: "Mentorado específico", pasta: "Pasta da Biblioteca"};
const audiences = {...destinations, interno: "Privado", aula: "Material de aula"};
const visibility = {privada: "Privada", publica: "Pública para mentorados"};
const comparable = value => String(value).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const values = rows => Object.fromEntries(rows.map(({id, nome, email}) => [id, nome || email || id]));
const currentDestination = item => item?.pasta_id ? "pasta" : item?.escopo === "mentorado" ? "mentorado" : "geral";

async function request(resource, method = "GET", data) {
  const response = await fetch("/api/mentoria-biblioteca?" + new URLSearchParams({resource}), {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    ...(data instanceof FormData ? {body: data} : data === undefined ? {} : {
      headers: {"Content-Type": "application/json"}, body: JSON.stringify(data),
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) {
    throw new Error(result?.error || (response.status === 413 ? "O arquivo excede o limite de envio." : "Não foi possível consultar a Biblioteca."));
  }
  return result;
}

function field(label, control) {
  const wrapper = element("label", "", label);
  wrapper.append(control);
  return wrapper;
}

function input(options = {}) {
  return Object.assign(element("input"), options);
}

function select(options, selected) {
  const control = element("select");
  for (const [value, name] of Object.entries(options)) control.add(new Option(name, value));
  if (selected !== undefined && Object.hasOwn(options, selected)) control.value = selected;
  return control;
}

function dialogs(root, title, fill, submit, refresh) {
  const modal = element("dialog");
  const form = element("form", "form-stack");
  const heading = element("h2", "", title);
  heading.id = "biblioteca-dialog-title";
  modal.setAttribute("aria-labelledby", heading.id);
  const controls = element("div", "integration-actions");
  const report = element("p", "notice");
  report.setAttribute("role", "alert");
  report.hidden = true;
  const save = Object.assign(element("button", "primary", "Salvar"), {type: "submit"});
  const cancel = button("Cancelar", () => modal.close());
  controls.append(save, cancel);
  fill(form);
  form.append(report, controls);
  modal.append(heading, form);
  modal.addEventListener("close", () => modal.remove());
  modal.addEventListener("cancel", event => { if (cancel.disabled) event.preventDefault(); });
  form.onsubmit = async event => {
    event.preventDefault();
    save.disabled = cancel.disabled = true;
    notice(report, "");
    try {
      await submit();
      modal.close();
      await refresh("Biblioteca atualizada.");
    } catch (error) { notice(report, error.message); }
    finally { save.disabled = cancel.disabled = false; }
  };
  root.append(modal);
  modal.showModal();
}

function destinationFields(form, data, item, lessonEdit) {
  const destination = select(destinations, currentDestination(item));
  const mentored = select({"": "Selecione", ...values(data.mentorados)}, item?.mentorado_id);
  const folder = select({"": "Selecione", ...values(data.pastas)}, item?.pasta_id);
  const mentorField = field("Mentorado", mentored);
  const folderField = field("Pasta", folder);
  if (!lessonEdit) form.append(field("Destino", destination), mentorField, folderField);
  const update = () => {
    mentored.disabled = mentorField.hidden = lessonEdit || destination.value !== "mentorado";
    folder.disabled = folderField.hidden = lessonEdit || destination.value !== "pasta";
    mentored.required = !mentored.disabled;
    folder.required = !folder.disabled;
  };
  destination.onchange = update;
  update();
  return () => ({
    destino: destination.value,
    mentoradoId: mentored.disabled ? "" : mentored.value,
    pastaId: folder.disabled ? "" : folder.value,
  });
}

function materialModal(root, data, item, refresh) {
  let getDestination;
  const existingFile = Boolean(item?.storage_path);
  const title = input({required: true, value: item?.nome || ""});
  const category = select(categories, item?.categoria);
  const notes = Object.assign(element("textarea"), {value: item?.observacao || "", rows: 3});
  const mode = select({arquivo: "Enviar arquivo", link: "Adicionar link"}, item && !existingFile ? "link" : "arquivo");
  const file = input({type: "file", accept: ".csv,.doc,.docx,.gif,.jpeg,.jpg,.mov,.mp4,.pdf,.png,.ppt,.pptx,.txt,.webm,.webp,.xls,.xlsx,.zip"});
  const url = input({type: "url", value: item && !existingFile ? item.url_original || item.url : ""});
  const fileField = field(existingFile ? "Substituir arquivo" : "Arquivo", file);
  const urlField = field("Link do material", url);
  const update = () => {
    fileField.hidden = file.disabled = mode.value !== "arquivo";
    urlField.hidden = url.disabled = mode.value !== "link";
    file.required = !file.disabled && !existingFile;
    url.required = !url.disabled;
  };
  mode.onchange = update;
  update();
  dialogs(root, item ? "Editar material" : "Adicionar material", form => {
    form.append(field("Nome", title), field("Categoria", category), field("Observação", notes));
    getDestination = destinationFields(form, data, item, item?.origem === "aula");
    form.append(field("Tipo de material", mode), fileField, urlField);
  }, async () => {
    const values = {...getDestination(), origem: item?.origem || "biblioteca", nome: title.value.trim(),
      categoria: category.value, observacao: notes.value.trim(), modo: mode.value, url: url.disabled ? "" : url.value.trim()};
    if (item) values.id = item.id;
    const body = new FormData();
    for (const [key, value] of Object.entries(values)) body.append(key, value);
    if (!file.disabled && file.files[0]) body.append("arquivo", file.files[0]);
    await request("files", item ? "PATCH" : "POST", body);
  }, refresh);
}

function folderModal(root, folder, refresh) {
  const title = input({required: true, value: folder?.nome || ""});
  const notes = Object.assign(element("textarea"), {value: folder?.descricao || "", rows: 3});
  const scope = select(visibility, folder?.visibilidade);
  dialogs(root, folder ? "Editar pasta" : "Criar pasta", form => {
    form.append(field("Nome da pasta", title), field("Descrição", notes), field("Visibilidade", scope));
  }, () => request("folders", folder ? "PATCH" : "POST", {
    ...(folder ? {id: folder.id} : {}), nome: title.value.trim(), descricao: notes.value.trim(), visibilidade: scope.value,
  }), refresh);
}

function moveMaterial(root, data, item, refresh) {
  let getDestination;
  dialogs(root, "Mover material", form => {
    form.append(element("p", "hint", item.nome));
    getDestination = destinationFields(form, data, item, false);
  }, () => request("files", "PUT", {id: item.id, origem: item.origem || "biblioteca", ...getDestination()}), refresh);
}

function externalLink(url) {
  try {
    const target = new URL(url);
    if (target.protocol !== "http:" && target.protocol !== "https:") return null;
    return Object.assign(link(target.href, "Abrir material", "secondary"), {target: "_blank", rel: "noopener noreferrer"});
  } catch { return null; }
}

export async function mountBiblioteca(root) {
  const catalog = section("Biblioteca da Mentoria");
  const folders = section("Pastas");
  const status = element("p", "notice");
  status.setAttribute("role", "status");
  const filters = element("div", "fields");
  const search = input({type: "search", placeholder: "Nome, observação, mentorado ou aula"});
  const audience = select({"": "Todos", geral: audiences.geral, mentorado: audiences.mentorado, interno: audiences.interno, aula: audiences.aula});
  const category = select({"": "Todas", ...categories});
  const folder = select({"": "Todas", raiz: "Sem pasta"});
  const mentored = select({"": "Todos"});
  filters.append(field("Buscar material", search), field("Acesso", audience), field("Categoria", category), field("Pasta", folder), field("Mentorado", mentored));
  const list = element("div", "integration-content");
  const folderList = element("div", "integration-content");
  const actions = element("div", "integration-actions");
  const empty = () => ({arquivos: [], pastas: [], mentorados: []});
  let data = empty();
  let ready = false;
  const add = button("Adicionar material", () => materialModal(root, data, null, refresh), true);
  const createFolder = button("Criar pasta", () => folderModal(root, null, refresh));
  const reload = button("Atualizar Biblioteca", () => refresh());
  actions.append(add, createFolder, reload);

  async function remove(resource, item, trigger) {
    if (!window.confirm(`Confirma a exclusão de "${item.nome}"?`)) return;
    trigger.disabled = true;
    try {
      await request(resource, "DELETE", {id: item.id});
      await refresh("Item removido.");
    } catch (error) { notice(status, error.message); }
    finally { trigger.disabled = false; }
  }
  function renderFolders() {
    folderList.replaceChildren();
    for (const item of data.pastas) {
      const card = section(item.nome, [visibility[item.visibilidade], item.descricao].filter(Boolean).join(" · "));
      const controls = element("div", "integration-actions");
      const removeButton = button("Excluir", () => remove("folders", item, removeButton));
      controls.append(button("Ver materiais", () => { folder.value = item.id; render(); }),
        button("Editar", () => folderModal(root, item, refresh)), removeButton);
      card.append(controls);
      folderList.append(card);
    }
    if (!data.pastas.length && ready) folderList.append(element("p", "hint", "Nenhuma pasta criada."));
  }
  function render() {
    list.replaceChildren();
    const query = comparable(search.value.trim());
    for (const item of data.arquivos) {
      const scope = item.origem === "aula" ? "aula" : item.escopo;
      if ((category.value && category.value !== item.categoria) ||
          (audience.value && audience.value !== scope) ||
          (mentored.value && mentored.value !== item.mentorado_id) ||
          (folder.value && (folder.value === "raiz" ? item.pasta_id : folder.value !== item.pasta_id))) continue;
      const facts = [scope && audiences[scope], categories[item.categoria], item.pasta_nome, item.mentorado_nome, item.modulo_nome, item.aula_nome];
      if (!comparable([item.nome, item.observacao, item.mentorado_email, ...facts].join(" ")).includes(query)) continue;
      const card = section(item.nome, facts.filter(Boolean).join(" · "));
      if (item.observacao) card.append(element("p", "hint", item.observacao));
      const controls = element("div", "integration-actions");
      const anchor = externalLink(item.url);
      if (anchor) controls.append(anchor);
      controls.append(button("Editar", () => materialModal(root, data, item, refresh)),
        button("Mover", () => moveMaterial(root, data, item, refresh)));
      if (item.origem !== "aula") {
        const removeButton = button("Excluir", () => remove("files", item, removeButton));
        controls.append(removeButton);
      }
      card.append(controls);
      list.append(card);
    }
    if (!list.children.length && ready) list.append(element("p", "hint", "Nenhum material encontrado."));
  }
  function replaceOptions(control, options) {
    const active = control.value;
    control.replaceChildren(...Object.entries(options).map(([value, name]) => new Option(name, value)));
    if (Object.hasOwn(options, active)) control.value = active;
  }
  async function refresh(success = "") {
    reload.disabled = add.disabled = createFolder.disabled = true;
    notice(status, success || "Carregando Biblioteca…", true);
    try {
      data = await request("files");
      ready = true;
      replaceOptions(folder, {"": "Todas", raiz: "Sem pasta", ...values(data.pastas)});
      replaceOptions(mentored, {"": "Todos", ...values(data.mentorados)});
      render();
      renderFolders();
      notice(status, success, Boolean(success));
    } catch (error) { notice(status, success ? success + " Atualize a Biblioteca para conferir." : error.message, Boolean(success)); }
    finally {
      reload.disabled = false;
      add.disabled = createFolder.disabled = !ready;
    }
  }
  search.oninput = audience.onchange = category.onchange = folder.onchange = mentored.onchange = render;
  catalog.append(actions, filters, status, list);
  folders.append(folderList);
  root.append(catalog, folders);
  await refresh();
}
