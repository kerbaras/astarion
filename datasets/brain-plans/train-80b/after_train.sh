#!/bin/bash
# Waits for the training run to exit, then runs the merge + FP8 export if it finished cleanly.
cd /workspace
until grep -q "^EXIT" train.out; do sleep 60; done
if grep -q '^EXIT 0' train.out && grep -q '"event": "done"' train.out; then bash post_train.sh; else echo TRAIN_FAILED >> post.log; fi
