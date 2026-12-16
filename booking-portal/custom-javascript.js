/* Elitinerary: links from the booking portal back to elitinerary.com.
   Paste into Nuitee Connect > Storefront > Site settings > Custom JavaScript. */
(function () {
  var LINKS = [
    ["Our favourites", "https://elitinerary.com/#favourites"],
    ["Trip planner", "https://elitinerary.com/planner.html"],
    ["Calculator", "https://elitinerary.com/#calculator"]
  ];
  var CSS =
    ".eli-links{display:flex;align-items:center;gap:22px;margin-right:18px;font:500 14px/1 Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}" +
    ".eli-links a{color:#0B1F2A;text-decoration:none;white-space:nowrap}" +
    ".eli-links a:hover,.eli-links a:focus-visible{color:#0F6E6E;text-decoration:underline;text-underline-offset:4px}" +
    "@media (max-width:820px){.eli-links{gap:12px;margin-right:8px;font-size:12.5px}}" +
    "@media (max-width:560px){.eli-links a.eli-opt{display:none}.eli-links{gap:10px;margin-right:4px;font-size:12px}}";
  function ensure() {
    if (!document.getElementById("eli-links-css")) {
      var s = document.createElement("style");
      s.id = "eli-links-css";
      s.textContent = CSS;
      document.head.appendChild(s);
    }
    var menu = document.querySelector("header .menu");
    if (!menu || menu.querySelector(".eli-links")) return;
    var nav = document.createElement("nav");
    nav.className = "eli-links";
    nav.setAttribute("aria-label", "Elitinerary main site");
    LINKS.forEach(function (l, i) {
      var a = document.createElement("a");
      a.href = l[1];
      a.textContent = l[0];
      if (i === 0) a.className = "eli-opt";
      nav.appendChild(a);
    });
    menu.insertBefore(nav, menu.firstChild);
  }
  ensure();
  new MutationObserver(ensure).observe(document.documentElement, { childList: true, subtree: true });
})();
