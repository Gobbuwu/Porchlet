# The scene's pictures (ADR 0073)

`porch.py` renders the wall and lamp behind the client's review page with Blender's Python module
(`bpy`): `python3 porch.py` for the desk size, `python3 porch.py phone` for a phone. `porch1` is lit,
`porch0` unlit. The PNGs were then saved as WebP into `src/app/scene/`.

`render_door.py` renders the door behind `/`, `/login` and the two-factor step (#306).
