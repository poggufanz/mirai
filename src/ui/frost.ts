import Shell from 'gi://Shell';
import St from 'gi://St';

export function frostLayer() {
  return new St.Widget({
    style_class: 'mirai-frost',
    x_expand: true,
    y_expand: true,
    visible: false,
    reactive: false,
  });
}

// BlurEffect paints a rectangle. Stop above rounded corners, except where
// the Shell and GTK sections meet at a straight, shared edge.
export function setFrost(layer: St.Widget, enabled: boolean, joined = false) {
  const classes = joined ? 'mirai-frost mirai-joined' : 'mirai-frost';
  if (layer.style_class !== classes) layer.style_class = classes;
  layer.visible = enabled;
  if (!!layer.get_effect('glass') === enabled) return;
  if (enabled)
    layer.add_effect_with_name(
      'glass',
      new Shell.BlurEffect({mode: Shell.BlurMode.BACKGROUND, radius: 24, brightness: 0.93}),
    );
  else layer.remove_effect_by_name('glass');
}
