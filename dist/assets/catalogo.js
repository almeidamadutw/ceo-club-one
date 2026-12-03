"use strict";

const normalize = (value) => value.toLocaleLowerCase("pt-BR").normalize("NFD").replace(/\p{Diacritic}/gu, "");
const searchWords = (value) => normalize(value).trim().split(/\s+/).filter(Boolean);
const matches = (app, words) => words.every((word) => app.searchText.includes(word));

const apps = Array.from(document.querySelectorAll(".app-card"), (card) => {
  const name = card.querySelector("h3").textContent;
  const alias = card.querySelector(".app-alias")?.textContent ?? "";
  const description = card.querySelector("p").textContent;
  return {
    card,
    category: card.dataset.category,
    searchText: normalize([name, alias, description, card.dataset.keywords].join(" ")),
  };
});

const catalogSearch = document.querySelector("#catalog-search");
const filters = Array.from(document.querySelectorAll("[data-filter]"));
const catalogCount = document.querySelector("#catalog-count");
const catalogEmpty = document.querySelector("#catalog-empty");
let currentFilter = "todos";

function updateCatalog() {
  const words = searchWords(catalogSearch.value);
  let visibleCount = 0;

  for (const app of apps) {
    const inCategory = currentFilter === "todos" || app.category === currentFilter;
    app.card.hidden = !inCategory || !matches(app, words);
    if (!app.card.hidden) visibleCount += 1;
  }

  catalogEmpty.hidden = visibleCount !== 0;
  catalogCount.textContent = resultLabel(visibleCount);
}

function selectFilter(filter) {
  currentFilter = filter;
  for (const button of filters) {
    button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
  }
  updateCatalog();
}

function resultLabel(count) {
  if (count === 0) return "Nenhum aplicativo encontrado.";
  if (count === 1) return "1 aplicativo encontrado.";
  return count + " aplicativos encontrados.";
}

catalogSearch.addEventListener("input", updateCatalog);
for (const button of filters) {
  button.addEventListener("click", () => selectFilter(button.dataset.filter));
}
function resetCatalog() {
  catalogSearch.value = "";
  selectFilter("todos");
}

document.querySelector("#reset-catalog").addEventListener("click", () => {
  resetCatalog();
  catalogSearch.focus();
});
document.addEventListener("reset-app-catalog", resetCatalog);

document.querySelector("#catalog-search-field").hidden = false;
document.querySelector("#catalog-controls").hidden = false;
