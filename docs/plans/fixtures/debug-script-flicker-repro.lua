camera.frame()
wait_sim_time(1.0)
camera.zoom(25)

for frame = 1, 8 do
  wait_frames(1)
  capture(string.format(".codex-task-logs/flicker-%02d.png", frame))
end

quit()
