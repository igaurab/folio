// How far a MacBook's lid is open, in degrees (90: the screen stands upright). The Mac has a sensor for it (most since
// 2019), and Chrome and Edge let a page listen to it once you have picked it from their list (WebHID). It can't be asked:
// it says where the lid is once a second, and whenever that changes.

const SENSOR = { vendorId: 0x05ac, productId: 0x8104, usagePage: 0x20, usage: 0x8a };
const REPORT = 1; // the report the angle comes in, as nine bits
const WAIT = 4000; // ms: nothing heard by then: it doesn't work here

const ours = (d) => d.vendorId === SENSOR.vendorId && d.productId === SENSOR.productId && d.collections.some((c) => c.usagePage === SENSOR.usagePage && c.usage === SENSOR.usage);

export const hasHinge = () => 'hid' in navigator && /Mac/.test(navigator.platform) && !navigator.maxTouchPoints;

export class Hinge {
  /** told: called with the angle whenever the sensor says it. */
  constructor(told) {
    this.told = told;
    this.device = null;
  }

  /**
   * ask: let the browser show its list if you haven't picked the sensor yet (from a click). Resolves once it has been
   * heard, or to false when there is none to listen to; fails when it stays silent.
   */
  async open(ask) {
    let device = (await navigator.hid.getDevices()).find(ours);
    if (!device && ask) device = (await navigator.hid.requestDevice({ filters: [SENSOR] })).find(ours);
    if (!device) return false;
    this.device = device;
    const first = new Promise((done, fail) => {
      this.first = done;
      this.timer = setTimeout(() => fail(new Error('The lid sensor says nothing')), WAIT);
    });
    device.addEventListener('inputreport', this.heard);
    if (!device.opened) await device.open();
    await first;
    return true;
  }

  heard = (e) => {
    if (e.reportId !== REPORT || e.data.byteLength < 2) return;
    clearTimeout(this.timer);
    this.told(e.data.getUint16(0, true) & 0x1ff);
    this.first();
  };

  close() {
    clearTimeout(this.timer);
    const { device } = this;
    this.device = null;
    if (!device) return;
    device.removeEventListener('inputreport', this.heard);
    device.close().catch((err) => console.warn('hinge', err));
  }
}
