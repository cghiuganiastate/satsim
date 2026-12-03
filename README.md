# Satellite Simulator Readme
Here you will find the links to go to the satellite simulator:

[Main Satellite Simulator](https://cghiuganiastate.github.io/satsim/)

Here is the link to the spacecraft editor where you can setup your spacecraft:

[Spacecraft Editor](https://cghiuganiastate.github.io/satsim/editor/)

![Spacecraft above Earth](BG_2.jpg)

# User Guide
## Satellite Simulator
When you first start the satellite simulator, you should see a screen which gives you the option to load your spacecraft .stl file, your docking port .stl file, your spacecraft config .json file, and your initial position .json file. You can press the button to start the simulation using the default model and config to play around with it.

Once you are in the simulation, you can find the controls in the bottom left corner. Your state is in the top right corner. If you are in orbit or selfie stick camera mode, you can left click and drag to move the camera around, and scroll to zoom. This webapp uses the backtick key as its modifier. This is usually to the left of the 1 key, and shared with the ~ key. 

| Default Controls | Action |
| --- | --- |
| WASDQE | Translation |
| IJKLUO | Rotations |
| C | Cycle camera modes |
| V | Toggle Lights |
| Caps Lock | Fine control mode |
| T | Cycle attitude actuator(thrusters, reaction wheels or CMG) |

You start paused. Return to your starting location and orientation after leaving the docking area to redock. Once you are docked, the game will pause, to unpause/undock press \`+P. For ease of use \`+F is also bound to undock. Controls can be remapped, and you can save your changes using the export button. Fine Control mode will activate the thrusters for a blip, and then wont fire again until you lift off the key and press again. You can set the duration of the blip using the timed firing slider.

### Docking
To dock, you must manuver your spacecraft to a certain position, speed, and orientation. The docking port STL model will have a collision box generated for it. For reliability, this is a simple *bounding box* enclosing the whole STL file. This means if you model a tunnel for your docking port, you will be *unable to fly inside it*.
(The reason for this is that collisions for non-convex shapes is computationally hard to solve)
In the updated version, there are two docking locations: press \`+Z to toggle the HUD showing docking alignment for location 1 and 2.
| To set starting location & orientation | Start->Rotate/Translate S/C->Export Position |
| --- | --- |
| To set second docking port location | Start->Fly to second docking port location->Export Position |

### Autopilot
Press the + on the Autopilot Window to open it. Apply code will compile it, the enabled checkbox will run the code. Export program will download the program, and import will load whatever file you give it. You have an input box if you need to input text to your program, and an output box if you need to read values from your program as its running.
 
If you thought I was nice enough to give you an actual autopilot, think again haha. But I show you how to read in your state information, and activate controls. That should be enough to get you started. Want more? Do more! Pacman is loving it. You might need to dig around the code to read what variables are what for more advanced autopilot features...or maybe I'll just give you a full list of measurements you have and thats that. 

## Editor
The editor is where you will be setting up your Model, Thrusters, Cameras, CMGs and RWs, and Lights. All units are in metric. This may be updated in the future.

The camera is an orbit camera, you can click and drag to move the camera around, and scroll to zoom. When importing STLs from Solidworks, you may need to scale them by .001, if so please check that box there to scale your model into meters.

The editor might have little bugs where visualizations dont update unless you turn stuff off and on again. Please take note of this.

If you have geometry inside your model, weird things might happen. I will try to patch it out as issues occur but please take care.

### Export/Import
You can resume editing your config by importing it, and you can export it to save it and edit it later. Usually drag and drop works for most files.

### Thrusters
Thrusters can be bound using autobind(recommended), or you can bind them to any button(be careful you dont cause a conflict). In the editor you can see a preview of what your controls will do.

### Attitude
The postions of reaction wheels have no effect so those lines may be left blank. Also, I think if your reaction wheels are not orthogonal or you have more than 3, the simulation may freak out. This may also happen if you have more than 1 CMG, I haven't tested it. Please let me know if this happens.

# Problems
If you have any problems, or suggestions for improvements, please let me know. 

Good luck and have fun!

