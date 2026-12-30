import L from "leaflet";
import { countFilters, filterOf, groupPlaces, type Place, type PlaceFilter } from "./places";

export type MarkerKey = { label: string; color: string; icon: SVGElement };
type Legend = Map<PlaceFilter, MarkerKey>;

function describe(place: Place, key: MarkerKey) {
  return place.venueLabel && place.venueLabel !== place.displayName ? place.venueLabel : key.label;
}

// Equal arcs show which filters are present, including a single park among many shops.
function ring(keys: MarkerKey[]) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 36 36");
  svg.setAttribute("aria-hidden", "true");
  const step = 100 / keys.length;
  keys.forEach(({ color }, i) => {
    const arc = document.createElementNS(ns, "circle");
    arc.setAttribute("cx", "18");
    arc.setAttribute("cy", "18");
    arc.setAttribute("r", "15.5");
    arc.setAttribute("pathLength", "100");
    arc.setAttribute("fill", "none");
    arc.setAttribute("stroke", color);
    arc.setAttribute("stroke-width", "5");
    arc.setAttribute("stroke-dasharray", step - 0.8 + " 100");
    arc.setAttribute("stroke-dashoffset", String(-step * i));
    svg.append(arc);
  });
  return svg;
}

function breakdown(counts: Map<PlaceFilter, number>, legend: Legend) {
  const summary = document.createElement("div");
  for (const [id, key] of Array.from(legend)) {
    if (!counts.has(id)) continue;
    const line = document.createElement("div");
    const count = document.createElement("b");
    count.textContent = String(counts.get(id));
    line.style.color = key.color;
    line.append(key.icon.cloneNode(true), key.label, count);
    summary.append(line);
  }
  return summary;
}

export function markers(map: L.Map, places: Place[], legend: Legend) {
  const layer = L.layerGroup().addTo(map);
  function reserve() {
    const el = map.getContainer(),
      aside = el.closest(".pilot")?.querySelector("aside");
    return aside && parseFloat(getComputedStyle(el).getPropertyValue("--reserve"))
      ? Math.max(0, el.getBoundingClientRect().right - aside.getBoundingClientRect().left)
      : 0;
  }
  let groups: { cell: Place[]; latlng: L.LatLng; marker?: L.Marker }[] = [];
  function syncVisible() {
    const bounds = map.getBounds().pad(0.25);
    for (const group of groups) {
      if (bounds.contains(group.latlng)) {
        group.marker ??= makeMarker(group.cell, group.latlng).addTo(layer);
      } else if (group.marker) {
        layer.removeLayer(group.marker);
        group.marker = undefined;
      }
    }
  }
  function draw() {
    layer.clearLayers();
    const zoom = map.getZoom();
    const cells = groupPlaces(places, (p) => map.project([p.latitude, p.longitude], zoom));
    // Anchor on an actual venue inside the zone, even for disjoint polygons.
    groups = cells.map((cell) => ({ cell, latlng: L.latLng(cell[0].latitude, cell[0].longitude) }));
    syncVisible();
  }
  function makeMarker(cell: Place[], latlng: L.LatLng) {
    const zoom = map.getZoom(),
      p = cell[0];
    const many = cell.length > 1;
    const counts = countFilters(cell);
    const entries = Array.from(legend).filter(([id]) => counts.has(id));
    const keys = entries.map(([, key]) => key);
    const node = document.createElement("span");
    node.className = "poi-dot";
    if (keys.length > 1) {
      node.classList.add("mixed");
      node.append(ring(keys), String(cell.length));
    } else {
      node.style.backgroundColor = keys[0].color;
      node.append(keys[0].icon.cloneNode(true));
      if (many) {
        const badge = document.createElement("b");
        badge.textContent = String(cell.length);
        node.append(badge);
      }
    }
    const title = many
      ? entries.map(([id, k]) => k.label + " (" + counts.get(id) + ")").join(", ")
      : describe(p, keys[0]) + " — " + p.displayName;
    const marker = L.marker(latlng, {
      icon: L.divIcon({ className: "poi-marker", html: node, iconSize: [36, 36] }),
      alt: title,
      bubblingMouseEvents: false,
    });
    marker.on("add", () => marker.getElement()?.setAttribute("aria-label", title));

    if (many && zoom < map.getMaxZoom()) {
      marker.bindTooltip(() => breakdown(counts, legend), {
        className: "poi-tooltip",
        direction: "auto",
        offset: [16, 0],
      });
      marker.on("click", () => {
        const next = Math.min(zoom + 2, map.getMaxZoom());
        map.setView(map.unproject(map.project(latlng, next).add([reserve() / 2, 0]), next), next, {
          animate: false,
        });
      });
    } else {
      const content = document.createElement("div");
      for (const place of cell) {
        const key = legend.get(filterOf(place))!;
        const category = document.createElement("small");
        category.style.color = key.color;
        category.append(key.icon.cloneNode(true), describe(place, key));
        const name = document.createElement("strong");
        name.textContent = place.displayName;
        content.append(category, name);
      }
      marker.bindPopup(content, {
        className: "poi-description",
        maxWidth: 215,
        offset: [0, -12],
        autoPanPaddingTopLeft: L.point(14, 58),
        autoPanPaddingBottomRight: L.point(reserve() + 16, 24),
      });
    }
    return marker;
  }
  draw();
  map.on("zoomend", draw);
  map.on("moveend", syncVisible);
  return () => {
    map.off("zoomend", draw);
    map.off("moveend", syncVisible);
    layer.remove();
  };
}
