# Login shells (bash -lc) reset PATH in /etc/profile; put the project venv back in front.
VIRTUAL_ENV=/project/.venv
case ":$PATH:" in
  *":$VIRTUAL_ENV/bin:"*) ;;
  *) PATH="$VIRTUAL_ENV/bin:$PATH" ;;
esac
export VIRTUAL_ENV PATH
