/* Syn donate button/form for other websites.
 * <script src="https://YOUR-SYN-HOST/embed.js" data-campaign="my-campaign-slug" async></script>
 * Inserts an iframe right after the script tag and keeps it as tall as the form. */
(function () {
  "use strict";
  var script = document.currentScript;
  if (!script) return;
  var slug = script.getAttribute("data-campaign");
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return;
  var origin = new URL(script.src).origin;

  var frame = document.createElement("iframe");
  frame.src = origin + "/embed/" + encodeURIComponent(slug);
  frame.title = "Donate";
  frame.setAttribute("loading", "lazy");
  frame.setAttribute("allow", "payment");
  frame.style.cssText = "width:100%;max-width:480px;height:520px;border:0;display:block;";
  script.parentNode.insertBefore(frame, script.nextSibling);

  window.addEventListener("message", function (event) {
    if (event.origin !== origin) return;
    if (event.source !== frame.contentWindow) return;
    var d = event.data;
    if (!d || d.type !== "syn:resize" || d.slug !== slug) return;
    var h = Number(d.height);
    if (!isFinite(h)) return;
    frame.style.height = Math.min(Math.max(Math.round(h), 200), 3000) + "px";
  });
})();
