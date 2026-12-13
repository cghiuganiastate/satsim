<div align="center">

# SatSim - Iowa State University

**Six-Degree-of-Freedom Spacecraft Simulator**

Explore spacecraft translation, attitude control, and docking in an interactive browser environment.

[**Launch Simulator**](https://sm-nasim.github.io/satsim/) · [**Open Spacecraft Editor**](https://sm-nasim.github.io/satsim/editor/) · [**Report an Issue**](https://github.com/sm-nasim/satsim/issues)

![Spacecraft above Earth](BG_2.jpg)

</div>

## Overview

SatSim provides a 3D environment for practicing spacecraft maneuvers and exploring custom spacecraft configurations. Use the included scenario to get started, or import your own spacecraft geometry, propulsion layout, and docking setup.

- **6DOF motion:** control translation along three axes and rotation in roll, pitch, and yaw.
- **Attitude control:** switch between thrusters, reaction wheels, and control moment gyroscopes (CMGs).
- **Custom spacecraft:** configure models, mass properties, thrusters, cameras, and lights in the editor.
- **Docking practice:** maneuver toward a docking structure or a configured static target spacecraft.
- **Vehicle inspection:** fly around Dream Chaser near Gateway. SatSim’s model uses a mesh by HappyEnte and an [Orbiter adaptation by francisdrake](https://www.orbiter-forum.com/resources/tenacity-dream-chaser.5532/).
- **Flight feedback:** monitor position, velocity, attitude, fuel, and docking status.
- **Collision visualization:** compare the visual collision bounds with the actual physics box.
- **Custom keyboard controls:** remap movement keys and import or export your bindings.
- **Touch and gamepad support:** on-screen joystick, throttle slider, and gyro attitude control on phones and tablets; a standard gamepad (Xbox-style) flies the spacecraft on any device.

## Quick Start

1. Open the [simulator](https://sm-nasim.github.io/satsim/).
2. Choose the option to start with the default model and configuration.
3. The simulation begins paused. Hold **Backtick** and press **P** to resume or undock.
4. Use **W / S / A / D / Q / E** to translate and **I / K / J / L / U / O** to rotate.
5. Press **C** to change camera mode. In orbit and selfie-stick views, drag with the left mouse button to move the camera and scroll to zoom.

> **Backtick** is the ` key, usually located to the left of **1** and shared with **~**. Hold it while pressing a shortcut key.

### Dream Chaser autopilot demo

Start the default scenario and open **Autopilot** in the lower-right corner. Select **Run demo** to undock from Gateway, fly past Dream Chaser, and return to the original docking zone. Watch the current flight phase in Autopilot or open **Flight log** to review the maneuvers. The **Program editor** contains the demo code and accepts your own JavaScript controller.

## Flight Controls

### Movement

These are the default bindings. The training hull uses red for X (left and right), green for Y (up and down), and blue for Z (forward and aft). The bottom-center navball shows the spacecraft's attitude relative to the simulator world axes. Its equator is the world X–Z plane, with +Y and −Y at +90° and −90°.

| Action | Positive direction | Negative direction |
| --- | --- | --- |
| Translate X | A | D |
| Translate Y | E | Q |
| Translate Z | W | S |
| Pitch | K | I |
| Yaw | J | L |
| Roll | O | U |

Select **Customize Controls** in the simulator to change or reset movement bindings. Your preferences are saved in the current browser; export them to transfer a layout to another browser or computer.

### Touch and Gamepad Controls

Phones and tablets automatically show on-screen flight controls (desktops never do; force them on or off for testing with the `?mobileControls=on` or `?mobileControls=off` URL parameter):

| Control | Location | Action |
| --- | --- | --- |
| Virtual joystick | Bottom left | Up/down (+Y/−Y) and side-to-side (+X/−X) translation |
| Forward/backward slider | Right edge | Push up for forward (+Z), pull down for backward (−Z). It springs back to center (no thrust) when released. |
| Gyro | **Gyro** button | Tilt the phone to command pitch, yaw, and roll. Tap **Calibrate** while holding the phone comfortably to define the neutral pose. |
| Pause / Stop / Reset / Camera | Top left | Touch equivalents of **Backtick + P**, **Space**, **Backtick + R**, and **C** |

Every analog input has a deadzone: the joystick ignores the inner 18% of its travel, the slider ignores the 12% around its center, and all gyro axes ignore tilts under 15°. Gyro roll shares that deadzone but pulses its thrusters only 25% of the time, so roll feels much weaker than pitch and yaw. Gyro attitude needs a device with motion sensors and works over HTTPS or localhost; iOS shows a permission prompt when **Gyro** is first tapped.

### Local Development Server

`serve.py` serves the simulator over plain HTTP on port 8001 by default (`runserve.bat` does the same on Windows). Browsers only expose motion sensors to **secure origins**, which plain `http://<pc-ip>` is not, so the phone gyro needs one of these:

- `python serve.py --https` — additionally starts an HTTPS server on port 8443. The first run generates a self-signed certificate (`selfsigned-cert.pem` / `selfsigned-key.pem`); accept the browser's "not private" warning once (Advanced → Proceed) and the gyro works over the local network. `--port`, `--tls-port`, and `--https-only` adjust the setup, and the URL of your PC is printed (install the `qrcode` Python package to also get a scannable code).
- `adb reverse tcp:8001 tcp:8001` with the phone connected over USB — then open `http://localhost:8001` on the phone. Localhost counts as a secure origin, so no certificate is involved.
- Chrome flag `chrome://flags/#unsafely-treat-insecure-origin-as-secure` — add `http://<pc-ip>:8001` and relaunch Chrome.

A connected gamepad works on any device, desktop included, using the standard browser mapping (an Xbox-style controller in XInput mode):

| Gamepad input | Action |
| --- | --- |
| Left stick | Side-to-side and up/down translation |
| Right stick | Yaw (left/right) and pitch (up/down; push forward = pitch down) |
| RT / LT | Forward / backward translation |
| LB / RB | Roll left / right |
| D-pad | Translation mirroring the left stick |
| Start | Pause or resume |
| A | Stop all motion |

Gamepad sticks ignore the inner 18% of their travel and the triggers ignore the first 15% of pull. Thrusters fire through the same fuel-consuming path as keyboard input, so custom key bindings, disabled thrusters, and the autopilot all keep working alongside these controls.

### View and Simulation Shortcuts

| Control | Action |
| --- | --- |
| C | Cycle camera modes |
| V | Toggle spacecraft lights |
| T | Cycle attitude-control modes |
| Caps Lock | Toggle fine-control mode |
| Backtick + P | Pause or resume; undock when docked |
| Backtick + F | Alternate pause/resume and undock shortcut |
| Backtick + R | Reset the simulation |
| Backtick + H | Toggle collision and hull visualization |
| Backtick + B | Toggle docking-zone boxes |
| Backtick + V | Toggle spotlight guides |
| Backtick + \\ | Toggle the orientation gizmos (spacecraft, docking ports, world origin) |
| Backtick + X | Toggle distance information |
| Backtick + Z | Cycle the docking zone shown in the HUD |

## Load a Custom Scenario

Use the start-page upload fields to supply your scenario files. The interface supports:

| File | Purpose |
| --- | --- |
| Spacecraft model (`.stl`, `.glb`) | Geometry of the spacecraft you control. GLB also carries materials and textures. |
| Docking-port model (`.stl`) | Geometry of the docking structure |
| Complete configuration (`.json`) | Spacecraft properties and component configuration |
| Initial position and orientation (`.json`) | Starting spacecraft pose and supported docking parameters |
| Second spacecraft model (`.stl`) | Optional static target geometry |
| Second spacecraft position (`.json`) | Placement of the static target |
| Second spacecraft docking location (`.json`) | Docking reference for the static target |

The repository includes [an example spacecraft configuration](example-spacecraftconfig.json), [a target position file](example-secondspacecraftposition.json), and [a target docking-location file](example-secondspacecraft_dockingport.json) for reference.

### Docking

Use the docking information in the HUD to monitor your approach. After undocking, leave the docking area before attempting to dock again. A successful docking pauses the simulation; use **Backtick + P** or **Backtick + F** to undock.

### Inspect Collision Bounds

Press **Backtick + H** to display both spacecraft collision representations:

- **Green wireframe:** the visual collision bounding box.
- **Magenta edges:** the actual Cannon physics collision box.

These boxes should overlap as the spacecraft translates and rotates. The browser console also reports the model transforms, bounding-box measurements, body pose, shape offset, and center-of-mass metadata to help diagnose alignment issues.

## Spacecraft Editor

Open the [editor](https://sm-nasim.github.io/satsim/editor/) to build or revise a spacecraft configuration.

1. **Import the model.** Load your spacecraft GLB or STL and check its dimensions and orientation.
2. **Set the units.** Use metric units throughout. Convert millimeter-based CAD exports to meters with a scale factor of `0.001`; inch-based exports require `0.0254`.
3. **Configure mass properties.** Enter the spacecraft mass, fuel, inertia, and center-of-mass information.
4. **Add components.** Configure thrusters, cameras, lights, reaction wheels, and CMGs as needed.
5. **Export the configuration and model.** Choose GLB to keep colors and textures or STL for geometry only. Load the exported files together in the simulator.

Import a saved configuration to continue editing later. In the editor, left-drag to orbit the camera and scroll to zoom.

### Scale and Coordinate Consistency

New editor exports store model scale, position, and rotation in the JSON configuration. Load that config with the original CAD STL or a source model exported by the editor. The simulator applies the model transform and CG translation once. Component positions receive the same CG translation. Keep the original CAD as the editor source when revising a design.

The editor opens unscaled geometry by default. Enable **Apply unit scale** for files authored in units other than meters. SatSim GLB exports also remember the editor pose for model-only reimports. When a reimported STL matches the stock training mesh, the editor restores its built-in colors and labels. Use the matching JSON to restore the component setup and the pose of an STL export.

To migrate a configuration from the older editor, import its original JSON and the STL exported with it. The editor restores the hull, cameras, lights, and reaction wheels to their editing coordinates and keeps the original thruster positions. Saved rotation and translation entries remain editable. Export a fresh configuration and model together to carry the restored placement into the simulator.

Thruster key assignments in the editor refer to internal control commands. Physical keyboard remapping is managed separately through **Customize Controls** in the simulator.

### Current Limitations

- Some editor visualizations may require toggling their visibility off and on after a change.
- Reaction-wheel positions currently do not affect the simulation.
- Nonorthogonal reaction-wheel layouts, configurations with more than three wheels, and multiple-CMG configurations require further validation.

## Troubleshooting

| Issue | Suggested action |
| --- | --- |
| Spacecraft does not move | Resume the simulation and check the active control bindings and available fuel. |
| Model appears too large or too small | Check the CAD export units and the scale applied in the editor. |
| Editor visualization appears stale | Toggle the affected visualization off and on. |
| Collision appears displaced | Enable collision visualization and compare the green and magenta boxes; inspect the console transforms. |
| Published site shows an older version | Wait for the [Pages deployment](https://github.com/sm-nasim/satsim/actions) to finish, then hard refresh with **Cmd + Shift + R** on macOS or **Ctrl + Shift + R** on Windows/Linux. |

## Feedback and Issue Reports

Submit bugs and suggestions through [GitHub Issues](https://github.com/sm-nasim/satsim/issues). For reproducible reports, include your browser and operating system, the steps to reproduce the issue, relevant model and configuration files, and any console errors or screenshots.
