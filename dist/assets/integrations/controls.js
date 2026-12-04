import {element, notice} from "../hub-common.js";

export function section(title, description) {
  const node = element("section", "admin-box");
  node.append(element("h2", "", title));
  if (description) node.append(element("p", "hint", description));
  return node;
}

export function button(label, handler, primary = false) {
  const node = element("button", primary ? "primary" : "secondary", label);
  node.type = "button";
  node.addEventListener("click", handler);
  return node;
}

export function status(node, message, success = false) {
  notice(node, message, success);
}
