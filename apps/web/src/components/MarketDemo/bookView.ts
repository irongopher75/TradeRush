import type { DemoChange, DemoLevel, DemoOrder, DemoSnapshot } from "../../lib/demoMarket";
import { formatRupees } from "../../lib/format";
import { prefersReducedMotion } from "../../lib/motion";

/** The rows of blocks the book has room for, and those kept under its scale for your shares. */
const ROWS = 13;
const YOUR_ROWS = 2;
/** The scale between the two, in pixels. */
const SCALE = 34;
/** Rows per second squared. */
const GRAVITY = 70;
/** Between one share trading and the next. */
const STAGGER_MS = 70;
const TO_YOU_MS = 560;
const TO_QUEUE_MS = 460;
const TO_BUYER_MS = 420;
const HALTED_ALPHA = 0.3;
const NARROW = 700;

type Kind = "buy" | "sell" | "yours";

interface Move {
  x: number;
  y: number;
  ms: number;
  thenLeave?: boolean;
  from?: { x: number; y: number; at: number };
}

/** One share. Columns count from the left, rows upwards from the floor of the book. */
interface Block {
  kind: Kind;
  x: number;
  y: number;
  /** Its row in the queue. */
  row: number;
  height: number;
  speed: number;
  alpha: number;
  /** When it may start to move. */
  at: number;
  /** One of your own orders. */
  mine: boolean;
  /** Came from your row, so a cancelled order goes back there. */
  fromYours: boolean;
  /** Its place in your row. */
  home: { x: number; y: number } | null;
  move: Move | null;
  /** The colour it takes once it starts to move. */
  becomes: Kind | null;
  /** Which way it goes as it fades: 1 up, -1 down. */
  leaving: 0 | 1 | -1;
  gone: boolean;
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const approach = (seconds: number, rate: number) => 1 - Math.exp(-seconds * rate);

/**
 * Draws the demo's order book as blocks and moves them when it changes. It knows no trading rules:
 * it compares order ids to see what is new, what was taken and what was cancelled. Colours and
 * type come from the design tokens. It draws only while something is moving.
 */
export class BookView {
  private context: CanvasRenderingContext2D | null;
  private book: DemoSnapshot | null = null;
  /** Everything on screen, leaving blocks included. */
  private blocks: Block[] = [];
  /** By order id. */
  private queued = new Map<number, Block>();
  private yours: Block[] = [];
  private frameId = 0;
  private before = 0;
  private alpha = 1;
  private hover = -1;
  private label = { x: 0, y: 0, placed: false };
  private width = 0;
  private ratio = 1;
  private gap = 0;
  private column = 0;
  private rowHeight = 0;
  private floor = 0;
  private yoursTop = 0;
  private colors: Record<Kind | "text" | "muted", string> | null = null;
  private font = "";

  constructor(
    private canvas: HTMLCanvasElement,
    private price: HTMLElement,
    private onPick: (level: number) => void,
  ) {
    this.context = canvas.getContext("2d");
    canvas.addEventListener("pointermove", this.onMove);
    canvas.addEventListener("pointerleave", this.onLeave);
    canvas.addEventListener("click", this.onClick);
    window.addEventListener("resize", this.onResize);
    // The price is measured, so it is placed again once the typeface is here.
    void document.fonts?.ready.then(this.wake);
  }

  destroy(): void {
    cancelAnimationFrame(this.frameId);
    this.canvas.removeEventListener("pointermove", this.onMove);
    this.canvas.removeEventListener("pointerleave", this.onLeave);
    this.canvas.removeEventListener("click", this.onClick);
    window.removeEventListener("resize", this.onResize);
  }

  update(book: DemoSnapshot, { fills, opening }: DemoChange): void {
    const now = performance.now();
    this.book = book;
    if (!this.width) this.layout();
    const queueMovesAt = this.take(fills, now);
    this.cancel(book.levels, opening);
    book.levels.forEach(({ side, orders }, x) =>
      orders.forEach((order, row) => {
        const block = this.queued.get(order.id);
        if (block) {
          if (block.row !== row) block.at = Math.max(block.at, queueMovesAt.get(x) ?? 0);
          block.row = row;
        } else {
          this.queued.set(order.id, this.arrive(order, side!, x, row, now, opening));
        }
      }),
    );
    while (this.yours.length > book.freeShares) {
      Object.assign(this.yours.pop()!, { move: null, leaving: 1 });
    }
    const added = new Set<Block>();
    while (this.yours.length < book.freeShares) {
      const block = this.add({ kind: "yours" });
      this.yours.push(block);
      added.add(block);
    }
    this.arrangeYours(added);
    this.wake();
  }

  /** Shares that traded leave from the bottom of their queue. Returns when the rest may close up. */
  private take(fills: DemoChange["fills"], now: number): Map<number, number> {
    const queueMovesAt = new Map<number, number>();
    fills.forEach((fill, index) => {
      const block = this.queued.get(fill.id);
      if (!block) return;
      this.queued.delete(fill.id);
      const at = now + index * STAGGER_MS;
      block.at = at;
      block.y = Math.min(block.y, block.row);
      if (!queueMovesAt.has(fill.level)) queueMovesAt.set(fill.level, at + 90);

      const youBought =
        fill.by === "you" ? fill.resting === "sell" : block.mine && fill.resting === "buy";
      if (youBought) {
        block.becomes = "yours";
        this.yours.push(block);
        return;
      }
      block.leaving = -1;
      const sold = fill.by === "you" ? this.yours.pop() : undefined;
      if (!sold) return;
      // Your share goes to the buyer, who leaves once it is there.
      block.at += 330;
      sold.at = at;
      sold.home = null;
      sold.move = { x: fill.level, y: 0, ms: TO_BUYER_MS, thenLeave: true };
    });
    return queueMovesAt;
  }

  /** Orders that went without trading. */
  private cancel(levels: DemoLevel[], opening: boolean): void {
    const present = new Set(levels.flatMap(({ orders }) => orders.map(({ id }) => id)));
    for (const [id, block] of this.queued) {
      if (present.has(id)) continue;
      this.queued.delete(id);
      if (block.fromYours && !opening) {
        block.mine = block.fromYours = false;
        this.yours.push(block);
      } else {
        block.leaving = opening ? -1 : 1;
      }
    }
  }

  private add(block: Partial<Block> & { kind: Kind }): Block {
    const added: Block = {
      x: 0,
      y: 0,
      row: 0,
      height: 1,
      speed: 0,
      alpha: 1,
      at: 0,
      mine: false,
      fromYours: false,
      home: null,
      move: null,
      becomes: null,
      leaving: 0,
      gone: false,
      ...block,
    };
    this.blocks.push(added);
    return added;
  }

  private arrive(
    { mine }: DemoOrder,
    side: "buy" | "sell",
    x: number,
    row: number,
    now: number,
    opening: boolean,
  ): Block {
    const offered = mine && side === "sell" ? this.yours.pop() : undefined;
    if (offered) {
      const move = { x, y: row, ms: TO_QUEUE_MS };
      return Object.assign(offered, {
        mine,
        fromYours: true,
        home: null,
        height: 1,
        at: now,
        row,
        move,
      });
    }
    let at = now;
    if (opening) at += 200 + Math.abs(x - this.book!.at) * 34 + row * 46;
    else if (!mine) at += Math.random() * 160 + (row % 5) * 60;
    return this.add({ kind: mine ? "yours" : side, mine, x, y: ROWS + YOUR_ROWS, row, at });
  }

  /**
   * Lays your shares out from the left, more rows than there is room for drawn thinner. The blocks
   * in `placed` are simply there; the others go to their place.
   */
  private arrangeYours(placed: ReadonlySet<Block>): void {
    const columns = this.book!.levels.length;
    const pitch = Math.min(1, YOUR_ROWS / Math.ceil(this.yours.length / columns));
    this.yours.forEach((block, index) => {
      const home = { x: index % columns, y: this.yoursTop - Math.floor(index / columns) * pitch };
      block.height = pitch;
      if (placed.has(block)) {
        Object.assign(block, home, { home, move: null });
      } else if (block.home?.x !== home.x || block.home.y !== home.y) {
        Object.assign(block, { home, speed: 0, leaving: 0, move: { ...home, ms: TO_YOU_MS } });
      }
    });
  }

  private layout(): void {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !this.book) return;
    this.width = width;
    this.ratio = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(width * this.ratio);
    this.canvas.height = Math.round(height * this.ratio);
    const narrow = width < NARROW;
    this.gap = narrow ? 2 : 3;
    this.column = (width + this.gap) / this.book.levels.length;
    this.rowHeight = (height - SCALE) / (ROWS + YOUR_ROWS);
    this.floor = ROWS * this.rowHeight;
    this.yoursTop = -1 - SCALE / this.rowHeight;

    const style = getComputedStyle(this.canvas);
    const token = (name: string) => style.getPropertyValue(name).trim();
    this.colors = {
      buy: token("--board-buyers"),
      sell: token("--board-sellers"),
      yours: token("--board-yours"),
      text: token("--text-high"),
      muted: token("--text-muted"),
    };
    this.font = `500 ${narrow ? "12px" : token("--size-caption")} ${style.fontFamily}`;
    this.arrangeYours(new Set(this.yours));
  }

  private onResize = () => {
    this.layout();
    this.wake();
  };

  private onMove = (event: PointerEvent) => this.setHover(this.levelAt(event));
  private onLeave = () => this.setHover(-1);
  private onClick = (event: MouseEvent) => this.onPick(this.levelAt(event));

  private levelAt({ clientX }: MouseEvent): number {
    return Math.floor((clientX - this.canvas.getBoundingClientRect().left) / this.column);
  }

  private setHover(level: number): void {
    if (level === this.hover) return;
    this.hover = level;
    this.wake();
  }

  private wake = () => {
    if (!this.frameId && this.width) this.frameId = requestAnimationFrame(this.frame);
  };

  private frame = (now: number) => {
    const seconds = Math.min(0.033, Math.max(0.001, (now - (this.before || now)) / 1000));
    const still = prefersReducedMotion();
    this.before = now;
    let moving = false;
    for (const block of this.blocks) {
      if (still) this.finish(block);
      else if (this.step(block, now, seconds)) moving = true;
    }
    this.blocks = this.blocks.filter(({ gone }) => !gone);
    if (this.movePrice(still ? 1 : approach(seconds, 8))) moving = true;

    const alpha = this.book!.halted ? HALTED_ALPHA : 1;
    this.alpha += (alpha - this.alpha) * (still ? 1 : approach(seconds, 9));
    if (Math.abs(alpha - this.alpha) > 0.01) moving = true;

    this.draw();
    this.frameId = 0;
    if (moving) this.wake();
    else this.before = 0;
  };

  /** Puts a block where it was going, for someone who asked for less motion. */
  private finish(block: Block): void {
    if (block.becomes) block.kind = block.becomes;
    block.becomes = null;
    if (block.move) {
      block.x = block.move.x;
      block.y = block.move.y;
      block.gone = block.move.thenLeave ?? false;
      block.move = null;
    } else if (block.leaving) {
      block.gone = true;
    } else if (!block.home) {
      block.y = block.row;
    }
  }

  /** Moves one block. True while it has somewhere to go. */
  private step(block: Block, now: number, seconds: number): boolean {
    if (now < block.at) return true;
    if (block.becomes) block.kind = block.becomes;
    block.becomes = null;

    const { move } = block;
    if (move) {
      move.from ??= { x: block.x, y: block.y, at: now };
      const done = Math.min(1, (now - move.from.at) / move.ms);
      block.x = move.from.x + (move.x - move.from.x) * easeInOut(done);
      block.y = move.from.y + (move.y - move.from.y) * easeInOut(done);
      if (done === 1) {
        block.move = null;
        if (move.thenLeave) block.leaving = -1;
      }
      return true;
    }
    if (block.leaving) {
      block.alpha -= seconds * 5;
      block.y += block.leaving * seconds * 4;
      block.gone = block.alpha <= 0;
      return true;
    }
    if (block.home) return false;
    if (block.y > block.row || block.speed) {
      block.speed -= GRAVITY * seconds;
      block.y += block.speed * seconds;
      if (block.y <= block.row) {
        block.y = block.row;
        // One small bounce.
        block.speed = block.speed < -7 ? -block.speed * 0.16 : 0;
      }
      return true;
    }
    block.y = block.row;
    return false;
  }

  /** The price stands in the gap between buyers and sellers, clear of the queues beside it. */
  private movePrice(share: number): boolean {
    const { at, levels } = this.book!;
    const half = this.price.offsetWidth / 2;
    const reach = Math.ceil(half / this.column);
    const beside = levels.slice(Math.max(0, at - reach), at + reach + 1);
    const top = Math.max(0, ...beside.map(({ orders }) => orders.length));
    const x = Math.max(half, Math.min(this.width - half, (at + 0.5) * this.column));
    const y = Math.max(this.price.offsetHeight, this.floor - (top + 0.55) * this.rowHeight);
    if (!this.label.placed) this.label = { x, y, placed: true };
    this.label.x += (x - this.label.x) * share;
    this.label.y += (y - this.label.y) * share;
    this.price.style.transform = `translate(${this.label.x.toFixed(1)}px, ${this.label.y.toFixed(1)}px) translate(-50%, -100%)`;
    return Math.abs(x - this.label.x) + Math.abs(y - this.label.y) > 0.4;
  }

  private draw(): void {
    const { context, colors, column, rowHeight, gap, floor, hover } = this;
    const { at, halted, levels } = this.book!;
    if (!context || !colors) return;
    context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    context.clearRect(0, 0, this.width, floor + SCALE + YOUR_ROWS * rowHeight);
    context.font = this.font;
    context.textBaseline = "top";
    this.drawHalts(context, colors.text);
    this.drawScale(context, colors);

    // A share on its way passes over the ones that stand still.
    const still = this.blocks.filter(({ move }) => !move);
    const moving = this.blocks.filter(({ move }) => move);
    for (const { kind, x, y, height, alpha, home } of [...still, ...moving]) {
      context.globalAlpha = Math.max(0, alpha) * (home ? 1 : this.alpha);
      context.fillStyle = colors[kind];
      const top = floor - (y + 1) * rowHeight + gap;
      this.shape(context, x * column, top, column - gap, rowHeight * height - gap);
      context.fill();
    }
    context.globalAlpha = 1;

    // Where a limit order would land.
    const level = levels[hover];
    if (halted || !level?.side || hover === at) return;
    context.strokeStyle = colors.text;
    context.lineWidth = 2;
    const top = floor - (level.orders.length + 1) * rowHeight + gap;
    this.shape(context, hover * column + 1, top + 1, column - gap - 2, rowHeight - gap - 2);
    context.stroke();
  }

  private drawHalts(context: CanvasRenderingContext2D, color: string): void {
    const { haltLow, haltHigh, levels } = this.book!;
    const pad = 6 + this.gap / 2;
    context.fillStyle = color;
    for (const { level, edge, align, inset } of [
      { level: haltLow, edge: haltLow, align: "left" as const, inset: pad },
      { level: haltHigh, edge: haltHigh + 1, align: "right" as const, inset: -pad },
    ]) {
      const x = edge * this.column - this.gap / 2 - 0.5;
      const underPrice = Math.abs(x - this.label.x) < this.price.offsetWidth / 2 + 8;
      const end = Math.max(20, this.label.y - this.price.offsetHeight - 8);
      context.fillRect(x, 0, 1, underPrice ? end : this.floor);
      context.textAlign = align;
      context.fillText(`Halts at ${formatRupees(levels[level]!.price)}`, x + inset, 0);
    }
  }

  private drawScale(
    context: CanvasRenderingContext2D,
    colors: Record<"text" | "muted", string>,
  ): void {
    const { hover, column, gap } = this;
    const { levels } = this.book!;
    const narrow = this.width < NARROW;
    context.textAlign = "center";
    levels.forEach(({ price }, index) => {
      const regular = (index - (levels.length - 1) / 2) % (narrow ? 5 : 2) === 0;
      if (!regular && index !== hover) return;
      // On a phone the price under the finger needs the room of its neighbours.
      if (narrow && hover >= 0 && hover !== index && Math.abs(hover - index) < 4) return;
      context.fillStyle = index === hover ? colors.text : colors.muted;
      context.fillText(formatRupees(price), (index + 0.5) * column - gap / 2, this.floor + 9);
    });
  }

  private shape(
    context: CanvasRenderingContext2D,
    ...box: [x: number, y: number, width: number, height: number]
  ): void {
    context.beginPath();
    context.roundRect(...box, 2);
  }
}
