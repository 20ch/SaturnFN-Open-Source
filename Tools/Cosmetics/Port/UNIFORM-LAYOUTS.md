The shader bridge can derive uniform parameter layouts from generated metadata in a source Windows client, then compare them with the Mac client's read-only probe output. This step supplies parameter offsets; it does not establish material or shader compatibility by itself.

Run the metadata reader without launching the source executable:

```sh
node Tools/Cosmetics/Port/uniform-layout.js source \
  --exe "/path/to/source/FortniteClient-Win64-Shipping.exe" \
  --struct FViewUniformShaderParameters \
  --output Saved/Cosmetics/source-view-layout.json
```

Convert the target probe's log into the same named member structure:

```sh
node Tools/Cosmetics/Port/uniform-layout.js probe \
  --log Saved/Cosmetics/native-view-layout.log \
  --struct FViewUniformShaderParameters \
  --output Saved/Cosmetics/native-view-layout.json
```

Repeat with `FPrimitiveUniformShaderParameters` when a shader references the Primitive buffer. The probe recognizes View and Primitive by their first member name. For any other structure, pass the member array offset measured on View in this build: `MacReflectProbe <PID> uniform-layout:FTranslucentBasePassUniformParameters:104`. Nested members then print their structure type (`type=FFogUniformParameters`), which can be read the same way. Resource indices inside a uniform buffer count every resource member of the flattened layout in offset order, nested structures included. Output files must be new, to preserve earlier evidence. The source report includes the executable hash, member names and offsets, generated function RVAs, and resource indices. The probe report includes member types, dimensions, array counts and resource indices.

The PE reader finds a structure by its UTF-16 name, locates its generated initializer through x64 RIP-relative references, and follows its bounded metadata constructor chain. It does not contain build-specific addresses and refuses unknown constructor patterns, cyclic chains, missing names and out-of-range offsets. No executable instructions are run.

Map every constant component and resource actually used by a shader. A field with the same name can change from an inline constant array into a resource: in 17.40, `View.SkyIrradianceEnvironmentMap` is an SRV; in Mac 13.40 it is an inline array. Matching names or a successful Metal compile alone cannot validate that binding. Keep unsupported fields explicit in the import report.
