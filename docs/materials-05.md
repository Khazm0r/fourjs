# Lighting and materials in scene mode

The WebGPU renderer and CPU snapshots in four.js 0.5 use a GGX specular
lobe, height-correlated Smith visibility and Schlick Fresnel. Existing
scene commands still work. Highlights and dark tones can change when
re-rendering an older scene.

```four
=scene ambient=.28 bg=#162034
plane 16 12 #253148 rough=.42
sphere .9 x-2 bottom=0 #d99546 metal=.9 rough=.2
sphere .9 bottom=0 #d99546 metal=.9 rough=.75
sphere .9 x2 bottom=0 #d99546 metal=0 rough=.2
light dir=1,-2,-2 color=#ffebcf intensity=1.5
light dir=-1,-.4,1 color=#acd7ff intensity=.75 shadow=0
camera 3 3 9 target=0,.8,0 fov=38
```

* `color` and light colors are sRGB. Shading uses linear RGB and the
  result goes through the sRGB output transfer curve.
* `metal=0` gives a dielectric surface with 4% reflectance at normal
  incidence. `metal=1` tints the specular response with the base color
  and removes the diffuse part, including diffuse ambient. A metal needs
  a directional or point light to be visible. The renderer does not
  sample an environment map or trace reflections of nearby objects.
* `rough` controls the width of the highlight. Values below 0.045 are
  shaded at 0.045 to avoid singular highlights. Both paths use the
  normal-incidence limit of fully rough GGX as a low-cost approximation
  for multiple scattering. WebGPU also broadens highlights where normals
  change rapidly across a screen pixel.
* Existing four.js intensities use Lambert-normalized units. To compare
  with Three.js `MeshStandardMaterial`, scale the corresponding Three.js
  direct and ambient intensities by π. Point light intensity decays with
  inverse squared distance, capped at the value for 0.1 scene units.
* The first enabled shadow-casting sun uses a 2048 × 2048 depth texture.
  The 3 × 3 percentage-closer filter combines adjacent weights into four
  bilinear depth comparisons. CPU shots trace hard shadow rays and sample
  analytic shapes, so pixel values near silhouettes and shadow edges can differ.
