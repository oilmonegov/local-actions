/* Drawing without a framework: describe the page, then change only what differs, so that animations keep going. */

const SVG = 'http://www.w3.org/2000/svg';
const svgTags = new Set(['svg', 'path', 'circle', 'g', 'rect']);

export function h(tag, attributes = {}, ...children) {
    const element = svgTags.has(tag)
        ? document.createElementNS(SVG, tag)
        : document.createElement(tag);

    for (const [name, value] of Object.entries(attributes ?? {})) {
        if (value === null || value === undefined || value === false) {
            continue;
        }

        if (name.startsWith('on')) {
            element[name] = value;
        } else {
            element.setAttribute(name, value === true ? '' : value);
        }
    }

    element.append(
        ...children
            .flat(Infinity)
            .filter(
                (child) =>
                    child !== null && child !== undefined && child !== false,
            ),
    );

    return element;
}

const keyOf = (node) => node.dataset?.key;

const isSame = (one, other) =>
    one.nodeName === other.nodeName && keyOf(one) === keyOf(other);

/** Makes "now" look like "next". What is marked data-own looks after its own children. */
export function morph(now, next) {
    if (now.nodeType === Node.TEXT_NODE) {
        if (now.data !== next.data) {
            now.data = next.data;
        }

        return;
    }

    for (const { name } of Array.from(now.attributes)) {
        // Whether a step is open is for the reader to decide.
        if (!next.hasAttribute(name) && name !== 'open') {
            now.removeAttribute(name);
        }
    }

    for (const { name, value } of next.attributes) {
        if (now.getAttribute(name) !== value) {
            now.setAttribute(name, value);
        }
    }

    now.onclick = next.onclick;
    now.onsubmit = next.onsubmit;
    now.ontoggle = next.ontoggle;
    now.onchange = next.onchange;
    now.oninput = next.oninput;
    now.onkeydown = next.onkeydown;
    now.onscroll = next.onscroll;

    if (!now.hasAttribute('data-own')) {
        morphChildren(now, [...next.childNodes]);
    }
}

export function morphChildren(parent, next) {
    next.forEach((child, index) => {
        const there = parent.childNodes[index];
        const match =
            there && isSame(there, child)
                ? there
                : keyOf(child) &&
                  [...parent.childNodes]
                      .slice(index)
                      .find((node) => isSame(node, child));

        if (!match) {
            parent.insertBefore(child, there ?? null);

            return;
        }

        if (match !== there) {
            parent.insertBefore(match, there);
        }

        morph(match, child);
    });

    while (parent.childNodes.length > next.length) {
        parent.lastChild.remove();
    }
}
