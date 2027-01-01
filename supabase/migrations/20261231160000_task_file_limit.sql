-- Files on tasks can be up to 1 MB, on every plan (TASK_FILE_MAX in the apps). Files already there stay.
update storage.buckets set file_size_limit = 1048576 where id = 'task-files';
